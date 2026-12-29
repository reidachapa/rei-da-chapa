const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFile}=require('node:fs/promises');
const {resolve}=require('node:path');
const {randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const modulo=process.env.REI_PGLITE_MODULE;

for(const [mista,virada,uso] of [[false,false,true],[false,false],[true,false],[true,true]]) test(uso?'Uso interno respeita reserva de dois guaranás em combos':(virada?'Virada de competência • ':'')+'Estorno de combos + avulso'+(mista?' + hambúrguer com proteína e embalagem':''), {skip:!modulo}, async t=>{
  const {PGlite}=await import(pathToFileURL(modulo).href);
  const db=new PGlite();
  t.after(()=>db.close());
  const sql=async(name)=>readFile(resolve(__dirname,'../supabase/migrations/'+name+'.sql'),'utf8');
  const migrar=async name=>db.exec(await sql(name));
  const one=async(q,...args)=>(await db.query(q,args)).rows[0]?.r;
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create function auth.uid() returns uuid language sql as $$select '00000000-0000-4000-beef-000000000001'::uuid$$;
    create table public.estado(id text primary key,dados jsonb,atualizado_em timestamptz default now());
    grant select,update on public.estado to service_role;`);
  await migrar('20261203163250_rei_catalogo_pedidos');
  await migrar('20261204071304_rei_catalogo_selecao');
  await db.exec(`create function app_internal.rei_pdv_sessao() returns jsonb language sql as
    $$select jsonb_build_object('perfil',current_setting('teste.perfil'),'verificado',true)$$;
    create function public.rei_pdv_sessao() returns jsonb language sql as $$select '{}'::jsonb$$;
    grant usage on schema app_internal to authenticated; set teste.perfil='gerente';`);
  // Carrega tabela, proteções e RPC reais, sem a parte de sequências do PDV.
  await db.exec((await sql('20261205133043_rei_vendas_historico')).split('-- A reserva continuará')[0]);
  for(const nome of ['20261205192527_rei_catalogo_aviso','20261206001000_rei_catalogo_horarios',
    '20261206114000_rei_catalogo_atendimento','20261205203000_rei_catalogo_reservas','20261205203500_rei_catalogo_selecao_saldo',
    '20261213052000_rei_catalogo_montagens','20261213060000_rei_catalogo_fardos',
    '20261213042000_rei_tarifas_entrega','20261214010000_rei_catalogo_referencia_diaria',
    '20261215010000_rei_uso_empresa','20261223000000_rei_combos','20261228193000_rei_checkout_privado','20261228234500_rei_checkout_vinculo']) await migrar(nome);
  const centavos=mista?4102:2102,valor=centavos/100;
  const data=virada?'2026-12-31T23:55:00-03:00':await one("select to_char(now() at time zone 'America/Sao_Paulo','YYYY-MM-DD') r")+'T12:00:00-03:00';
  const loja={pedidos:[],produtos:['Gelo','Guaraná','Água'].map((nome,i)=>({
    id:'p'+i,nome,unidade:'un',preco:5,custo:2,estoque:10,categoria:'Bebida'}))};
  if(mista){
    loja.paes=[{id:'brioche',nome:'Brioche',estoque:5,custo:1}];
    loja.ingredientes=['carne','ovo','caixa','alheio'].map((id,i)=>({id,nome:id,
      categoria:['Carne','Proteína','Embalagens','Molho'][i],estoque:8,contagemEstoqueId:'inicial'}));
    loja.produtos.push({id:'burger',nome:'Especial',categoria:'Hambúrguer',preco:20,
      pao:'brioche',ingredientes:{carne:1,ovo:1,caixa:1}});
  }
  if(uso) Object.assign(loja,{despesas:[],pagamentos:[],perdas:[],caixa:[],carrinho:{}});
  if(uso) loja.produtos[1].estoque=2;
  const estado=()=>JSON.stringify({porLoja:{l1:loja}});
  await db.query("insert into public.estado(id,dados,rei_historico_revisao) values('atual',$1,1)",[estado()]);
  await db.exec("update public.rei_catalogo_aviso set inicio=to_char((now() at time zone 'America/Sao_Paulo')-interval '1 hour','HH24:MI'), fim=to_char((now() at time zone 'America/Sao_Paulo')+interval '1 hour','HH24:MI')");
  const fila=(a,d={})=>one('select public.rei_catalogo_fila($1,$2) r',a,JSON.stringify(d));
  await fila('setActive',{ativo:true});
  await fila('setSelection',{ids:loja.produtos.map(p=>p.id),revisao:(await fila('selection')).revisao});
  const {criarManipulador}=await import('../supabase/functions/rei-catalogo-pedidos/index.ts');
  const handler=criarManipulador({url:'http://127.0.0.1:48484',servico:'teste',publica:'teste',origens:[],
    rede:async(url,opts)=>{
      if(url.endsWith('rei_pdv_sessao'))return Response.json({perfil:'gerente',verificado:true});
      const {p_acao,p_dados}=JSON.parse(opts.body);
      return Response.json(await fila(p_acao,p_dados));
    }});
  async function chamar(action,params){
    const result=await handler(new Request('http://127.0.0.1:48484',{method:'POST',headers:{
      'Content-Type':'application/json',Authorization:'Bearer sessao.gerente.teste'},body:JSON.stringify({action,...params})}));
    const json=await result.json();
    assert.ok(result.ok,JSON.stringify(json));
    return json;
  }
  const combo=await chamar('saveCombo',{combo:{nome:'Dupla',ativo:true,preco:801,partes:[{id:'p0',q:1},{id:'p1',q:1}]}});
  const id=randomUUID(),token={id,claimToken:randomUUID(),versaoCombo:1,versaoMontagem:1,versaoCheckout:1};
  if(uso){
    const chave=randomUUID();
    const consumir=()=>one("select public.rei_uso_empresa($1,'l1','p1',1,2) r",chave);
    const ler=()=>one("select jsonb_build_object('loja',dados#>'{porLoja,l1}','usos',rei_usos_empresa) r from estado where id='atual'");
    const antes=await ler();
    await chamar('create',{requestId:id,totalEsperado:1602,itens:[{produtoId:'combo_'+combo.versao,quantidade:2,adicionais:[]}]});
    await assert.rejects(consumir(),/Saldo disponível insuficiente após reservas/);
    assert.deepEqual(await ler(),antes);
    assert.equal((await fila('discard',{id,autor:randomUUID()})).ok,true);
    const registro=await consumir();
    assert.equal(registro.valorTotal,2);
    assert.deepEqual(await consumir(),registro);
    loja.produtos[1].estoque=1;
    loja.produtos[1].ultimoUsoEmpresa=registro.id;
    assert.deepEqual(await ler(),{loja,usos:[registro]});
    return;
  }
  await chamar(mista?'checkout':'create',{...(mista?{modalidade:'retirada',taxaEntregaEsperada:0,
    contato:{nome:'Ana Exemplo',telefone:'11987654321'}}:{}),requestId:id,totalEsperado:centavos,itens:[
    {produtoId:'combo_'+combo.versao,quantidade:2,adicionais:[]},
    {produtoId:'p1',quantidade:1,adicionais:[]},...(mista?[{produtoId:'burger',quantidade:1,adicionais:[],reducoes:{}}]:[])]});
  const antigo=await fila('claim',{id,claimToken:randomUUID(),versaoMontagem:1,gerenteCheckout:true});
  assert.equal(antigo.code,'PDV_DESATUALIZADO');
  const {pedido}=await chamar('claim',token);
  const linhas=pedido.itens;
  const {montarCarrinho,calcularPreco}=require('../catalogo-pedidos-pdv.js');
  const html=await readFile(resolve(__dirname,'../index.html'),'utf8');
  const func=nome=>html.match(new RegExp('function '+nome+'\\([^\\n]+(?:\\n(?!function )[^\\n]*)*'))[0];
  const contexto={
    produtos:loja.produtos,getIng:id=>loja.ingredientes.find(i=>i.id===id),getPao:id=>loja.paes.find(i=>i.id===id),
    ehRefeicao:()=>false,calcularDiferencas:()=>({adicionados:[],removidos:[]}),
    window:{EstoqueIngredientes:require('../ingredient-stock.js'),CatalogoPedidosPDV:{calcularPreco},catalogoPedidosPDV:{temAtendimento:()=>true}},
    custoIng:()=>1
  };
  const vm=require('node:vm');
  vm.createContext(contexto);
  for(const nome of ['serializarIngs','consumirSaldoIngrediente','custoItem']){
    const linha=html.slice(html.indexOf('function '+nome+'(')).split('\n')[0];
    vm.runInContext(linha.split('function ').slice(1,2).map(s=>'function '+s)[0],contexto);
  }
  for(const nome of ['parseChave','chaveItem','getItemCarrinho','precoVendaUnitarioCarrinho','resumoCombos']){
    const trecho=func(nome);
    vm.runInContext(trecho.slice(0,trecho.indexOf('}')<trecho.indexOf('\n') && trecho.split('\n')[0].endsWith('}')?trecho.indexOf('\n'):undefined),contexto);
  }
  const pdv={buscarIngrediente:contexto.getIng,buscarProduto:id=>loja.produtos.find(p=>p.id===id),ehRefeicao:()=>false,
    chaveItem:contexto.chaveItem,lerItem:contexto.getItemCarrinho};
  const carrinho=montarCarrinho({itens:linhas},pdv);
  contexto.carrinho=carrinho;
  contexto.chaves=Object.keys(carrinho);
  const checkout=html.slice(html.indexOf('const itensPedido=[];let subtotal=0,custoTotal=0;'),html.indexOf('const subtotalBruto=fechamento.subtotalBruto;'));
  const venda=vm.runInContext(checkout+';({itens:itensPedido,subtotal,custoTotal})',contexto);
  assert.equal(Math.round(venda.subtotal*100),centavos);
  assert.equal(venda.custoTotal,mista?14:10);
  vm.runInContext(func('aplicarBaixaEstoqueCheckout').split('\n')[0],contexto);
  venda.baixasCombo=contexto.aplicarBaixaEstoqueCheckout(contexto.chaves);
  assert.deepEqual(loja.produtos.map(p=>p.estoque),mista?[8,7,10,undefined]:[8,7,10]);
  Object.assign(venda,{id,numero:777,catalogoReferencia:pedido.referencia,catalogoPosse:pedido.provaPosse,
    data,pago:true,pagamentos:{dinheiro:valor},total:valor,saldoDevido:0,status:'pronto'});
  if(mista){
    const cliente={...pedido.comprador,id:randomUUID(),numero:1,codigoCliente:1,enderecos:[]};
    loja.clientes=[cliente];loja.proximoNumeroCliente=2;
    Object.assign(venda,{tipo:'retirada',cliente:cliente.nome,clienteId:cliente.id,clienteNumero:1,
      conferencia:{acao:'criar',remetente:cliente.telefone,conferi:true,compartilhado:false}});
  }
  loja.pedidos.push(venda);
  const salvar=alteracoes=>one("select public.rei_estado_salvar_com_vendas(atualizado_em,clock_timestamp(),$1,$2) r from public.estado where id='atual'",estado(),JSON.stringify(alteracoes));
  await salvar([]);
  if(mista){
    assert.equal(await one('select count(*)::int r from app_internal.rei_checkout_vinculos'),1);
    delete venda.conferencia;
  }
  await chamar('complete',token);
  loja.pedidos=[];
  venda.status='finalizado';
  venda.finalizadoEm=venda.data;
  const alteracao={loja_id:'l1',pedido_id:id,dados:venda};
  await salvar([alteracao]);
  await chamar('saveCombo',{combo:{...combo,preco:1500,partes:[{id:'p2',q:3},{id:'p1',q:2}]}});
  if(mista){
    assert.deepEqual(loja.ingredientes.map(i=>i.estoque),[7,7,7,8]);
    assert.equal(loja.paes[0].estoque,4);
    Object.assign(loja.produtos[3],{preco:35,ingredientes:{alheio:3}});
    await salvar([]);
  }
  const caixa=async()=>{
    const historico=(await db.query('select dados from app_internal.rei_vendas_historico where dados is not null')).rows.map(x=>x.dados);
    return require('../monthly-cash.js').calcular({historico,despesas:[],compras:[]},data.slice(0,7),require('../order-adjustments.js').valorDevido).recebido;
  };
  assert.equal(await caixa(),centavos);
  if(virada){
    const depois='2027-01-01T00:05:00-03:00';
    assert.equal(await one('select app_internal.rei_catalogo_dia_operacional($1)=app_internal.rei_catalogo_dia_operacional($2) r',data,depois),true);
    // Relógio injetado só na cópia descartável. A condição de competência permanece intacta.
    await db.exec((await sql('20261228010000_rei_estorno_combo')).replaceAll('clock_timestamp()',"'"+depois+"'::timestamptz"));
    const foto=async()=>one(`select jsonb_build_array(
      (select jsonb_agg(e) from public.estado e),
      (select jsonb_agg(h) from app_internal.rei_vendas_historico h),
      (select jsonb_agg(a) from app_internal.rei_estornos_combo a),
      (select jsonb_agg(v) from app_internal.rei_checkout_vinculos v)) r`);
    const antes=await foto();
    const rev=await one("select rei_historico_revisao r from public.estado where id='atual'");
    await db.exec('set role authenticated');
    await assert.rejects(()=>one('select public.rei_estornar_combo($1,$2,true) r',id,rev),/outra competência/);
    await db.exec('reset role');
    assert.deepEqual(await foto(),antes);
    assert.equal(await caixa(),centavos);
    return;
  }
  await migrar('20261228010000_rei_estorno_combo');
  const saldo=()=>one("select dados#>'{porLoja,l1,produtos}' r from public.estado where id='atual'");
  const revisao=await one("select rei_historico_revisao r from public.estado where id='atual'");
  const estornar=async()=>{
    await db.exec('set role authenticated');
    try{return await one('select public.rei_estornar_combo($1,$2,true) r',id,revisao)}
    finally{await db.exec('reset role').catch(()=>{})}
  };
  await db.exec('set role anon');
  await assert.rejects(()=>one('select public.rei_estornar_combo($1,$2) r',id,revisao),/permission denied/);
  await db.exec('reset role');
  await db.exec("set teste.perfil='atendente'");
  await assert.rejects(estornar,/Somente gerente/);
  await db.exec("set teste.perfil='gerente'");
  await assert.rejects(()=>salvar([{...alteracao,dados:null}]),/Use o estorno/);
  assert.equal(await caixa(),centavos);
  await assert.rejects(()=>one('select public.rei_estornar_combo($1,$2) r',id,revisao),/período está aberto/);
  const recusado=async(q,erro)=>{
    await db.exec('begin');
    try{
      await db.exec(q);
      await assert.rejects(estornar,erro);
    }finally{await db.exec('rollback')}
    assert.equal(await caixa(),centavos);
    assert.equal(await one('select count(*)::int r from app_internal.rei_estornos_combo'),0);
  };
  for(const campo of ['data','finalizadoEm','pagoEm']){
    await recusado(`update app_internal.rei_vendas_historico set dados=jsonb_set(dados,'{${campo}}','"2001-01-01T00:00:00Z"')`,/outra competência/);
  }
  if(mista){
    await recusado(`update public.estado set dados=jsonb_set(dados,'{porLoja,l1,ingredientes,1,contagemEstoqueId}','"outra"')`,/contagem do ingrediente mudou/);
  }
  const protegido=await one("select jsonb_build_array(rei_usos_empresa,dados#>'{porLoja,l1,produtos,2}') r from public.estado where id='atual'");
  await assert.rejects(()=>one('select public.rei_estornar_combo($1,$2) r',id,Number(revisao)+1),/Atualize o histórico/);
  await db.exec('begin');
  try{
    await db.query(`update app_internal.rei_catalogo_pedidos set reserva=reserva||'{"ing:ovo":99}'::jsonb where id=$1`,[id]);
    await assert.rejects(estornar,/diferente da reserva/);
  }finally{
    await db.exec('rollback');
  }
  // Simula perda de gravação depois do registro de auditoria e da atualização
  // do histórico, comprovando rollback também dessas duas operações.
  await db.exec(`create function app_internal.falhar_gravacao() returns trigger language plpgsql as $$
    begin raise exception 'Falha simulada'; end $$;
    create trigger bloquear_gravacao before update on public.estado
      for each row execute function app_internal.falhar_gravacao();`);
  await assert.rejects(estornar,/Falha simulada/);
  await db.exec('drop trigger bloquear_gravacao on public.estado');
  assert.deepEqual((await saldo()).map(p=>p.estoque),mista?[8,7,10,undefined]:[8,7,10]);
  assert.equal(await caixa(),centavos);
  assert.equal(await one('select count(*)::int r from app_internal.rei_estornos_combo'),0);
  if(process.env.REI_BROWSER){
    const {spawn}=require('node:child_process');
    const child=spawn('python3',['tests/combos-estorno-mobile.py'],{stdio:['pipe','pipe','inherit']});
    const saida=new Promise(res=>child.on('exit',res));
    const enviar=data=>child.stdin.write(JSON.stringify(data)+'\n');
    enviar({venda,revisao});
    for await(const line of require('node:readline').createInterface({input:child.stdout})){
      const [acao,dados]=JSON.parse(line);
      if(acao==='historico'){
        enviar((await db.query('select dados from app_internal.rei_vendas_historico where dados is not null')).rows.map(x=>x.dados));
      }else{
        assert.equal(acao,'rei_estornar_combo');
        assert.deepEqual(dados,{p_id:id,p_revisao:revisao,p_periodo_aberto:true});
        const recibo=await estornar();
        assert.deepEqual(recibo,{centavos,repetido:false});
        enviar({data:recibo});
      }
    }
    assert.equal(await saida,0);
  }else
  assert.deepEqual(await estornar(),{centavos,repetido:false});
  assert.deepEqual(await estornar(),{centavos,repetido:true});
  assert.deepEqual((await saldo()).map(p=>p.estoque),mista?[10,10,10,undefined]:[10,10,10]);
  if(mista){
    const final=await one("select dados#>'{porLoja,l1}' r from public.estado where id='atual'");
    assert.deepEqual(final.ingredientes.map(i=>i.estoque),[8,8,8,8]);
    assert.equal(final.paes[0].estoque,5);
    assert.deepEqual(final.produtos[3].ingredientes,{alheio:3});
    assert.equal(final.produtos[3].preco,35);
  }
  assert.equal(await caixa(),0);
  assert.deepEqual(await one("select jsonb_build_array(rei_usos_empresa,dados#>'{porLoja,l1,produtos,2}') r from public.estado where id='atual'"),protegido);
  assert.deepEqual(await one("select venda->'pagamentos' r from app_internal.rei_estornos_combo"),{dinheiro:valor});
  assert.equal(await one("select (venda->>'custoTotal')::int r from app_internal.rei_estornos_combo"),mista?14:10);
  assert.equal(await one('select count(*)::int r from app_internal.rei_estornos_combo'),1);
  assert.equal(await one("select venda->>'numero' r from app_internal.rei_estornos_combo"),'777');
  await assert.rejects(()=>salvar([alteracao]),/já estornada/);
});
