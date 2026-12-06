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
    ...['a','b'].map(id => ({ id, nome: 'Lanche '+id, categoria: 'Lanche', preco: 10, pao: 'p', ingredientes: { bacon: 0.5 } })),
  ], ingredientes: [{ id: 'bacon', nome: 'Bacon', categoria: 'carne', precoExtra: 2, estoque: 6 }],
    paes: [{ id: 'p', estoque: 10 }] };
  await db.query("insert into public.estado(id,dados) values('atual',$1)", [JSON.stringify({ porLoja: { l1: loja } })]);
  const migrar = async nome => db.exec(await readFile(resolve(__dirname, '../supabase/migrations',nome),'utf8'));
  await migrar('20261203163250_rei_catalogo_pedidos.sql');
  await migrar('20261204071304_rei_catalogo_selecao.sql');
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
      'Content-Type':'application/json',...(sessao?{Authorization:sessao==='gerente'?'Bearer sessao.gerente.teste':'Bearer sessao.atendente.teste'}:{})},body:JSON.stringify({action,...dados})}));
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
});
