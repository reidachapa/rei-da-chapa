const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const modulo = process.env.REI_PGLITE_MODULE;
test('estoque livre na vitrine, criação, descarte e baixa confirmada no PDV', { skip: !modulo }, async t => {
  const { PGlite } = await import(pathToFileURL(modulo).href);
  const { criarManipulador } = await import('../supabase/functions/rei-catalogo-pedidos/index.ts');
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.estado(id text primary key, dados jsonb, atualizado_em timestamptz default now(), rei_historico_revisao bigint);
    grant select,update on public.estado to service_role;`);
  const loja = { produtos: [
    { id: 'garrafa', nome: '300ml Antarctica Retornável', categoria: 'Cerveja', preco: 5, estoque: 72 },
    ...['a','b'].map(id => ({ id, nome: 'Lanche '+id, categoria: 'Hambúrguer', preco: 10, pao: 'p', ingredientes: { bacon: 0.5 } })),
  ], ingredientes: [{ id: 'bacon', nome: 'Bacon', categoria: 'carne', precoExtra: 2, estoque: 6 }],
    paes: [{ id: 'p', estoque: 10 }] };
  await db.query("insert into public.estado(id,dados) values('atual',$1)", [JSON.stringify({ porLoja: { l1: loja } })]);
  const migrar = async nome => db.exec(await readFile(resolve(__dirname, '../supabase/migrations',nome),'utf8'));
  await migrar('20261203163250_rei_catalogo_pedidos.sql');
  await migrar('20261204071304_rei_catalogo_selecao.sql');
  await db.exec("create function public.rei_pdv_sessao() returns jsonb language sql as $$select '{}'::jsonb$$");
  await migrar('20261205192527_rei_catalogo_aviso.sql');
  await migrar('20261206001000_rei_catalogo_horarios.sql');
  await migrar('20261206114000_rei_catalogo_atendimento.sql');
  // São Paulo: sexta 20–04, sábado fechado, domingo 12–15. O turno é do dia da abertura.
  const semana = ['fechado','fechado','fechado','fechado','20:00-04:00','fechado','12:00-15:00'];
  const turno = async instante => (await db.query('select app_internal.rei_catalogo_turno($1,$2) r',[semana,instante])).rows[0].r;
  assert.equal((await turno('2026-12-04T22:59:59Z')).estado,'fechado');
  assert.equal((await turno('2026-12-04T23:00:00Z')).estado,'aberto');
  assert.equal((await turno('2026-12-05T06:59:59Z')).estado,'aberto');
  const fim = await turno('2026-12-05T07:00:00Z');
  assert.equal(fim.estado,'fechado');
  assert.equal(Date.parse(fim.mudancaEm),Date.parse('2026-12-06T15:00:00Z'));
  assert.equal((await turno('2026-12-06T18:00:00Z')).estado,'fechado');
  await db.exec("update public.rei_catalogo_aviso set inicio=to_char((now() at time zone 'America/Sao_Paulo')-interval '1 hour','HH24:MI'), fim=to_char((now() at time zone 'America/Sao_Paulo')+interval '1 hour','HH24:MI')");
  await db.exec('create table app_internal.rei_vendas_historico(loja_id text,pedido_id text,dados jsonb); grant select on app_internal.rei_vendas_historico to service_role');
  const rpc = async (acao,dados={}) => (await db.query('select public.rei_catalogo_fila($1,$2) r',[acao,JSON.stringify(dados)])).rows[0].r;
  await rpc('setActive',{ ativo:true });
  await rpc('setSelection',{ ids:['a','b','garrafa'],revisao:(await rpc('selection')).revisao });
  const handler = criarManipulador({url:'https://loja.example',servico:'teste',publica:'teste',origens:[],
    rede:async (url,opts) => {
      if(url.endsWith('rei_pdv_sessao')) return Response.json({perfil:opts.headers.Authorization.includes('gerente')?'gerente':'atendente',verificado:true});
      const {p_acao,p_dados}=JSON.parse(opts.body);
      return Response.json(await rpc(p_acao,p_dados));
    }});
  const chamar = async (action,dados={},sessao=false) => {
    const r=await handler(new Request('https://loja.example',{method:'POST',headers:{
      'Content-Type':'application/json',...(sessao?{Authorization:sessao==='gerente'?'Bearer gerente.'+btoa(JSON.stringify({sub:crypto.randomUUID()})).replace(/=+$/,'')+'.teste':'Bearer atendente.'+btoa(JSON.stringify({sub:crypto.randomUUID()})).replace(/=+$/,'')+'.teste'}:{})},body:JSON.stringify({action,...dados})}));
    return r.json();
  };
  const unidades=async id=>(await chamar('catalog')).produtos.find(p=>p.id===id)?.quantidadeDisponivel ?? 0;
  const pedido=(q,id='garrafa',extras=[])=>({requestId:randomUUID(),totalEsperado:q*(id==='garrafa'?500:1000+200*extras.length),
    itens:[{produtoId:id,quantidade:q,adicionais:extras}]});
  // Um pedido legado aberto também passa a comprometer saldo.
  const dez=pedido(10);
  await chamar('create',dez);
  await migrar('20261205203000_rei_catalogo_reservas.sql');
  await db.exec('set role service_role');
  // A pausa manual prevalece mesmo com todos os dias fechados; o replay preserva o recibo.
  await db.exec("reset role; update public.rei_catalogo_aviso set horarios_semanais=array_fill('fechado'::text,array[7]), ativo=false; set role service_role");
  assert.equal((await chamar('catalog')).atendimento.estado,'fechado');
  assert.equal((await chamar('create',pedido(10))).code,'FORA_DO_HORARIO');
  assert.equal(await unidades('garrafa'),62);
  await rpc('setActive',{ativo:false});
  assert.equal((await chamar('catalog')).atendimento.estado,'pausado');
  assert.equal(await unidades('garrafa'),62);
  assert.equal((await chamar('create',pedido(10))).code,'CATALOGO_PAUSADO');
  assert.equal(await unidades('garrafa'),62);
  assert.equal((await chamar('create',dez)).pedido.id,dez.requestId);
  await rpc('setActive',{ativo:true});
  await db.exec("reset role; update public.rei_catalogo_aviso set horarios_semanais=null; set role service_role");
  assert.equal(await unidades('garrafa'),62);
  assert.equal((await chamar('create',dez)).pedido.id,dez.requestId);
  assert.equal((await chamar('create',pedido(63))).code,'ESTOQUE_ALTERADO');
  assert.equal((await chamar('discard',{id:dez.requestId})).code,'ACESSO_NEGADO');
  await chamar('discard',{id:dez.requestId},true);
  assert.equal(await unidades('garrafa'),72);
  assert.deepEqual(await chamar('discard',{id:dez.requestId},true),{ok:true});
  assert.equal((await chamar('create',dez)).code,'PEDIDO_DESCARTADO');
  const tudo=pedido(72);
  const concorrentes=await Promise.all([chamar('create',tudo),chamar('create',pedido(72))]);
  assert.equal(concorrentes.filter(r=>r.pedido).length,1);
  assert.equal(concorrentes.filter(r=>r.code==='ESTOQUE_ALTERADO').length,1);
  const id=concorrentes.find(r=>r.pedido).pedido.id;
  assert.equal(await unidades('garrafa'),0);
  await chamar('discard',{id},true);
  const lanche=pedido(3,'a',['ing_bacon']);
  await chamar('create',lanche);
  assert.equal(await unidades('b'),3); // 6 - 3 × (0,5 + 1) = 1,5 de bacon.
  const claim={id:lanche.requestId,claimToken:randomUUID()};
  const posse=(await chamar('claim',claim,true)).pedido;
  const minutos=(Date.parse(posse.claimExpiraEm)-Date.now())/60000;
  assert.ok(minutos>59 && minutos<=60.1);
  const liberar={id:claim.id,claimExpiraEm:posse.claimExpiraEm};
  assert.equal((await chamar('liberarAtendimento',liberar,true)).code,'ACESSO_NEGADO');
  assert.deepEqual(await chamar('liberarAtendimento',liberar,'gerente'),{ok:true});
  assert.equal(await unidades('b'),3);
  assert.equal((await chamar('renew',claim,true)).code,'PEDIDO_EM_ATENDIMENTO');
  assert.equal((await chamar('claim',claim,true)).code,'PEDIDO_EM_ATENDIMENTO');
  claim.claimToken=randomUUID();
  await chamar('claim',claim,true);
  assert.equal((await chamar('liberarAtendimento',liberar,'gerente')).code,'PEDIDO_EM_ATENDIMENTO');
  assert.equal((await chamar('discard',{id:claim.id},true)).code,'PEDIDO_EM_ATENDIMENTO');
  await chamar('release',claim,true);
  assert.equal(await unidades('b'),3);
  claim.claimToken=randomUUID();
  await chamar('claim',claim,true);
  const atual=(await chamar('renew',claim,true)).pedido;
  assert.equal((await chamar('complete',claim,true)).code,'PDV_NAO_CONFIRMADO');
  loja.pedidos=[{id:claim.id,catalogoReferencia:posse.referencia,catalogoPosse:posse.provaPosse}]; loja.ingredientes[0].estoque=1.5; loja.paes[0].estoque=7;
  await assert.rejects(db.query("update public.estado set dados=$1 where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]),/CATALOGO_POSSE_ENCERRADA/);
  assert.equal(await unidades('b'),3);
  loja.pedidos[0].catalogoPosse=atual.provaPosse;
  await db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  assert.equal(await unidades('b'),3);
  assert.deepEqual(await chamar('complete',claim,true),{ok:true});
  assert.equal(await unidades('b'),3);
  await db.exec('reset role');
  await migrar('20261213052000_rei_catalogo_montagens.sql');
  loja.ingredientes[0].estoque=5;
  loja.paes[0].estoque=1;
  await db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  await db.exec('set role service_role');
  const montagem = pedido(1,'a');
  montagem.itens[0].reducoes = {bacon:1};
  const outra = pedido(1,'b',['ing_bacon']);
  outra.itens[0].reducoes = {};
  const disputa = await Promise.all([chamar('create',montagem),chamar('create',outra)]);
  const ganho = disputa.find(r => r.pedido).pedido;
  assert.equal(disputa.filter(r => r.pedido).length,1);
  assert.equal(disputa.filter(r => r.code==='ESTOQUE_ALTERADO').length,1);
  const assumir = { id: ganho.id, claimToken:randomUUID() };
  assert.equal((await chamar('claim',assumir,true)).code,'PDV_DESATUALIZADO');
  assert.equal((await chamar('claim',{...assumir,versaoMontagem:1},true)).pedido.id,ganho.id);
  assert.equal(await unidades('b'),0);

  await db.exec('reset role');
  await migrar('20261213060000_rei_catalogo_fardos.sql');
  loja.produtos[0].unidade='un';
  loja.produtos[0].unidadesPorFardo=8;
  await db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  await db.exec('set role service_role');
  const misto={requestId:randomUUID(), totalEsperado:8500, itens:[
    {produtoId:'garrafa',quantidade:2,fardo:8,adicionais:[]},
    {produtoId:'garrafa',quantidade:1,adicionais:[]}
  ]};
  const cotado=(await chamar('create',misto)).pedido;
  assert.equal(cotado.itens.find(item=>item.fardo).preco,4000);
  assert.equal(await unidades('garrafa'),55);
  const posseFardo={id:cotado.id,claimToken:randomUUID()};
  assert.equal((await chamar('claim',posseFardo,true)).code,'PDV_DESATUALIZADO');
  assert.equal((await chamar('claim',{...posseFardo,versaoFardo:1},true)).pedido.id,cotado.id);
  loja.produtos[0].unidadesPorFardo=12;
  await db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  assert.equal((await chamar('create',{...misto,requestId:randomUUID()})).code,'FARDO_ALTERADO');
  assert.equal((await chamar('create',misto)).pedido.itens.find(item=>item.fardo).fardo,8);
  assert.equal((await chamar('create',{requestId:randomUUID(),totalEsperado:30000,
    itens:[{produtoId:'garrafa',quantidade:5,fardo:12,adicionais:[]}]})).code,'ESTOQUE_ALTERADO');
  assert.equal(await unidades('garrafa'),55);

  await db.exec('reset role');
  await migrar('20261213042000_rei_tarifas_entrega.sql');
  await migrar('20261214010000_rei_catalogo_referencia_diaria.sql');
  await db.exec(`
    create function app_internal.horario_ficticio() returns trigger language plpgsql as $$
    begin new.criado_em := current_setting('teste.horario')::timestamptz; return new; end $$;
    create trigger aa_horario_ficticio before insert on app_internal.rei_catalogo_pedidos
    for each row execute function app_internal.horario_ficticio();
    truncate app_internal.rei_catalogo_limites;
    set teste.horario = '2026-12-14 09:29:59+00';
    set role service_role;
  `);
  const legado=(await chamar('create',misto)).pedido;
  assert.equal(legado.referencia,cotado.referencia);
  assert.equal(legado.referenciaPublica,undefined);
  const a=pedido(1), b=pedido(1);
  const [ra,rb,reenvio]=await Promise.all([chamar('create',a),chamar('create',b),chamar('create',a)]);
  assert.deepEqual(ra.pedido,reenvio.pedido);
  assert.deepEqual([ra.pedido.referenciaPublica.numero,rb.pedido.referenciaPublica.numero].sort(),[1,2]);
  assert.equal(ra.pedido.referenciaPublica.dataOperacional,'2026-12-13');
  await db.exec("set teste.horario = '2026-12-14 09:30:00+00'");
  const c=pedido(1);
  const primeiro=(await chamar('create',c)).pedido;
  assert.deepEqual(primeiro.referenciaPublica,{numero:1,dataOperacional:'2026-12-14'});
  assert.deepEqual((await chamar('create',a)).pedido.referenciaPublica,ra.pedido.referenciaPublica);
  const posseCurta={id:primeiro.id,claimToken:randomUUID()};
  const recebido=(await chamar('claim',posseCurta,true)).pedido;
  assert.deepEqual(recebido.referenciaPublica,primeiro.referenciaPublica);
  loja.pedidos.push({id:recebido.id,numero:900,numeroDia:23,catalogoReferencia:recebido.referencia,catalogoPosse:recebido.provaPosse});
  await db.query("update public.estado set dados=$1 where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  const confirmado=(await db.query("select dados #> '{porLoja,l1,pedidos}' pedidos from public.estado where id='atual'")).rows[0].pedidos.at(-1);
  assert.equal(confirmado.numero,900);
  assert.equal(confirmado.numeroDia,23);
  assert.deepEqual(confirmado.catalogoReferenciaPublica,primeiro.referenciaPublica);
  assert.deepEqual(await chamar('complete',posseCurta,true),{ok:true});

  await db.exec('reset role');
  const gravado = (await db.query("insert into app_internal.rei_vendas_historico(loja_id,pedido_id,dados) values('l1',$1,$2) returning dados",
    [recebido.id, JSON.stringify(loja.pedidos.at(-1))])).rows[0].dados;
  assert.deepEqual(gravado.catalogoReferenciaPublica,primeiro.referenciaPublica);
  assert.equal(gravado.numeroDia,23);

  await migrar('20261223000000_rei_combos.sql');
  await db.exec("select set_config('teste.horario',now()::text,false)");
  loja.produtos.push(...['uva','agua'].map(id=>({id,nome:id,categoria:'Suco',preco:5,custo:2,estoque:4,unidade:'un'})));
  await db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  await db.exec('set role service_role');
  await rpc('setSelection',{ids:['uva','agua'],revisao:(await rpc('selection')).revisao});
  const oferta={nome:'Dupla',preco:1001,ativo:true,partes:[{id:'uva',q:2},{id:'agua',q:1}]};
  const salvar=combo=>chamar('saveCombo',{combo},'gerente');
  assert.equal((await chamar('saveCombo',{combo:oferta},true)).code,'ACESSO_NEGADO');
  const salvo=await salvar(oferta);
  assert.ok(salvo.id,JSON.stringify(salvo));
  const kit='combo_'+salvo.versao;
  assert.equal(await unidades(kit),2);
  const compra={requestId:randomUUID(),totalEsperado:1501,itens:[kit,'uva'].map(produtoId=>({produtoId,quantidade:1,adicionais:[]}))};
  const tentativas=await Promise.all([compra,{...compra,requestId:randomUUID()}].map(x=>chamar('create',x)));
  assert.equal(tentativas.filter(x=>x.pedido).length,1,JSON.stringify(tentativas));
  const feito=tentativas.find(x=>x.pedido).pedido;
  assert.equal(await unidades(kit),0);
  assert.equal(await unidades('uva'),1);
  const linhas=(await db.query('select itens from app_internal.rei_catalogo_pedidos where id=$1',[feito.id])).rows[0].itens;
  assert.equal(linhas.reduce((s,i)=>s+i.quantidade*i.preco,0),1501);
  const {montarCarrinho,calcularPreco}=require('../catalogo-pedidos-pdv.js');
  const html=await readFile(resolve(__dirname,'../index.html'),'utf8');
  const func=nome=>html.match(new RegExp('function '+nome+'\\([^\\n]+(?:\\n(?!function )[^\\n]*)*'))[0];
  const contexto={
    produtos:loja.produtos,serializarIngs:()=>'',
    ehRefeicao:()=>false,calcularDiferencas:()=>({adicionados:[],removidos:[]}),
    window:{CatalogoPedidosPDV:{calcularPreco},catalogoPedidosPDV:{temAtendimento:()=>true}},
    custoItem:p=>p.custo
  };
  const vm=require('node:vm');
  vm.createContext(contexto);
  for(const nome of ['parseChave','chaveItem','getItemCarrinho','precoVendaUnitarioCarrinho','resumoCombos']){
    const trecho=func(nome);
    vm.runInContext(trecho.slice(0,trecho.indexOf('}')<trecho.indexOf('\n') && trecho.split('\n')[0].endsWith('}')?trecho.indexOf('\n'):undefined),contexto);
  }
  const pdv={buscarProduto:id=>loja.produtos.find(p=>p.id===id),ehRefeicao:()=>false,
    chaveItem:contexto.chaveItem,lerItem:contexto.getItemCarrinho};
  const carrinho=montarCarrinho({itens:linhas},pdv);
  contexto.carrinho=carrinho;
  contexto.chaves=Object.keys(carrinho);
  const checkout=html.slice(html.indexOf('const itensPedido=[];let subtotal=0,custoTotal=0;'),html.indexOf('const subtotalBruto=fechamento.subtotalBruto;'));
  const venda=vm.runInContext(checkout+';({itens:itensPedido,subtotal,custoTotal})',contexto);
  assert.equal(Math.round(venda.subtotal*100),1501);
  assert.equal(venda.custoTotal,8);
  const [grupo]=contexto.resumoCombos([venda]);
  assert.equal(grupo.bruto,10.01);
  assert.equal(grupo.custo,6);
  assert.equal(grupo.qtd,1);
  assert.equal(linhas[0].combo.preco,1001);
  await chamar('discard',{id:feito.id},true);
  assert.equal(await unidades(kit),2);
  const editado=await salvar({...salvo,preco:901});
  assert.equal(await unidades(kit),0);
  assert.equal(await unidades('combo_'+editado.versao),2);
  assert.equal((await salvar(salvo)).code,'COMBO_ALTERADO');
  const atualizado='combo_'+editado.versao;
  const novo=()=>({requestId:randomUUID(),totalEsperado:901,itens:[{produtoId:atualizado,quantidade:1,adicionais:[]}]});
  const expiravel=(await chamar('create',novo())).pedido;
  assert.equal(await unidades(atualizado),1);
  await db.exec('reset role');
  await db.query("update app_internal.rei_catalogo_pedidos set criado_em=now()-interval '61 minutes' where id=$1",[expiravel.id]);
  await db.exec('set role service_role');
  assert.equal(await unidades(atualizado),2);
  const ultima=novo();
  const original=(await chamar('create',ultima)).pedido;
  const tokenCombo={id:original.id,claimToken:randomUUID()};
  const antigo={...tokenCombo,versaoFardo:1,versaoMontagem:1};
  assert.equal((await chamar("claim",antigo,true)).code,"PDV_DESATUALIZADO");
  assert.equal(await unidades("uva"),2);
  tokenCombo.versaoCombo=1;
  const posseCombo=(await chamar('claim',tokenCombo,true)).pedido;
  for(const acao of ["renew","complete"]) assert.equal((await chamar(acao,antigo,true)).code,"PDV_DESATUALIZADO");
  assert.equal((await chamar("renew",tokenCombo,true)).pedido.id,original.id);
  await salvar({...editado,ativo:false});
  assert.equal(await unidades('combo_'+editado.versao),0);
  assert.equal((await chamar('create',ultima)).pedido.id,original.id);
  assert.equal(posseCombo.itens[0].combo.preco,901);
  const baixas=montarCarrinho(posseCombo,pdv);
  for(const [k,q] of Object.entries(baixas)) contexto.getItemCarrinho(k).produto.estoque-=q;
  loja.pedidos.push({id:original.id,numero:901,catalogoReferencia:posseCombo.referencia,catalogoPosse:posseCombo.provaPosse});
  const sincronizar=()=>db.query("update public.estado set dados=$1, atualizado_em=now() where id='atual'",[JSON.stringify({porLoja:{l1:loja}})]);
  await sincronizar();
  assert.deepEqual(await chamar('complete',tokenCombo,true),{ok:true});
  assert.deepEqual(await chamar('complete',tokenCombo,true),{ok:true});
  assert.equal(await unidades('uva'),2);
  const ativa=await salvar({...editado,versao:(await chamar('combos',{},'gerente')).combos[0].versao});
  assert.equal(await unidades('combo_'+ativa.versao),1);
  loja.produtos.find(p=>p.id==='uva').estoque=0;
  await sincronizar();
  assert.equal(await unidades('combo_'+ativa.versao),0);
  loja.produtos.find(p=>p.id==='uva').estoque=6;
  await sincronizar();
  assert.equal(await unidades('combo_'+ativa.versao),3);
});
