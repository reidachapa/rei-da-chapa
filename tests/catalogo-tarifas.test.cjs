const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

test('tarifas na Edge e PostgreSQL com reserva, fila e repetição', { skip: !process.env.REI_PGLITE_MODULE }, async t => {
  const { PGlite } = await import(pathToFileURL(process.env.REI_PGLITE_MODULE).href);
  const { criarManipulador } = await import('../supabase/functions/rei-catalogo-pedidos/index.ts');
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create table public.estado(id text primary key, dados jsonb, atualizado_em timestamptz default now(),rei_historico_revisao bigint);
    grant select,update on public.estado to service_role;`);
  await db.query("insert into public.estado(id,dados) values('atual',$1)",[JSON.stringify({porLoja:{l1:{
    produtos:[{id:'suco',nome:'Suco',categoria:'Suco',preco:5,estoque:72}],paes:[],ingredientes:[]
  }}})]);
  await db.exec("create function public.rei_pdv_sessao() returns jsonb language sql as $$select '{}'::jsonb$$");
  for (const nome of ['20261203163250_rei_catalogo_pedidos','20261204071304_rei_catalogo_selecao',
    '20261205192527_rei_catalogo_aviso','20261205203000_rei_catalogo_reservas','20261205203500_rei_catalogo_selecao_saldo',
    '20261206001000_rei_catalogo_horarios','20261206114000_rei_catalogo_atendimento','20261213042000_rei_tarifas_entrega']) {
    if (nome.includes('reservas')) await db.exec('create table app_internal.rei_vendas_historico(loja_id text,pedido_id text,dados jsonb); grant select on app_internal.rei_vendas_historico to service_role');
    await db.exec(await readFile(resolve(__dirname,'../supabase/migrations',nome+'.sql'),'utf8'));
  }
  await db.exec("update public.rei_catalogo_aviso set inicio=to_char((now() at time zone 'America/Sao_Paulo')-interval '1 hour','HH24:MI'), fim=to_char((now() at time zone 'America/Sao_Paulo')+interval '1 hour','HH24:MI')");
  await db.exec('set role service_role');
  const rpc = async (a,d={}) => (await db.query('select public.rei_catalogo_fila($1,$2) r',[a,JSON.stringify(d)])).rows[0].r;
  await rpc('setActive',{ativo:true});
  await rpc('setSelection',{ids:['suco'],revisao:(await rpc('selection')).revisao});
  const handler = criarManipulador({url:'https://test.local',servico:'test',publica:'test',origens:[],
    rede:async (u,o) => {
      if (u.endsWith('/rei_pdv_sessao')) return Response.json({verificado:true,perfil:o.headers.Authorization.includes('gerente')?'gerente':'atendente'});
      const {p_acao,p_dados}=JSON.parse(o.body);
      return Response.json(await rpc(p_acao,p_dados));
    }});
  async function call(action,props={},perfil='') {
    const r=await handler(new Request('https://test.local',{method:'POST',headers:{
      'Content-Type':'application/json',...(perfil?{Authorization:'Bearer '+perfil+'.teste.local'}:{})},
      body:JSON.stringify({action,...props})}));
    return {status:r.status,...await r.json()};
  }
  assert.equal((await call('deliverySettings',{},'atendente')).status,403);
  assert.equal((await call('setDeliverySettings',{},'atendente')).status,403);
  const cfg=await call('deliverySettings',{},'gerente');
  assert.equal(cfg.configurada,false);
  const gravar=(faixas,revisao)=>call('setDeliverySettings',{faixas,revisao},'gerente');
  const faixas=[[540,1080,599],[1140,0,499],[0,120,999],[120,240,1499],[240,420,1999]]
    .map(([inicio,fim,centavos])=>({inicio,fim,centavos}));
  for(const [min,valor] of [[539,null],[540,599],[1079,599],[1080,null],[1139,null],[1140,499],[1439,499],
    [0,999],[119,999],[120,1499],[239,1499],[240,1999],[419,1999],[420,null]]) {
    assert.equal((await db.query('select app_internal.rei_tarifa_minuto($1,$2) v',[JSON.stringify(faixas),min])).rows[0].v,valor);
  }
  const pedido=(modalidade,taxaEntregaEsperada)=>({modalidade,taxaEntregaEsperada,requestId:randomUUID(),
    itens:[{produtoId:'suco',quantidade:1,adicionais:[]}],totalEsperado:500});
  assert.equal((await call('deliveryQuote')).taxaEntrega,null);
  assert.equal((await call('create',pedido('entrega',null))).code,'TARIFA_ALTERADA');
  assert.equal((await call('create',pedido('retirada',0))).pedido.totalComEntrega,500);
  assert.equal((await gravar([...faixas,{inicio:1380,fim:30,centavos:5}],cfg.revisao)).status,400);
  const diaTodo=centavos=>[{inicio:0,fim:720,centavos},{inicio:720,fim:0,centavos}];
  const publicada=await gravar(diaTodo(599),cfg.revisao);
  assert.equal(publicada.configurada,true);
  assert.equal((await gravar([],cfg.revisao)).status,409);
  assert.equal((await call('deliveryQuote')).taxaEntrega,599);
  const p=pedido('entrega',599);
  const primeiro=(await call('create',p)).pedido;
  assert.equal(primeiro.total,500);
  assert.equal(primeiro.totalComEntrega,1099);
  assert.equal(primeiro.modalidade,'entrega');
  assert.ok(Number.isFinite(Date.parse(primeiro.horarioTarifa)));
  await gravar(diaTodo(799),publicada.revisao);
  assert.equal((await call('create',pedido('entrega',599))).code,'TARIFA_ALTERADA');
  assert.deepEqual((await call('create',p)).pedido,primeiro);
  const fila=await call('list',{},'atendente');
  assert.equal(fila.pedidos.length,2);
  assert.deepEqual(fila.pedidos.find(r=>r.id===p.requestId),primeiro);
  const claim=await call('claim',{id:p.requestId,claimToken:randomUUID()},'atendente');
  assert.equal(claim.pedido.taxaEntrega,599);
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,70);
  await db.exec("reset role; update public.rei_catalogo_aviso set horarios_semanais=array_fill('fechado'::text,array[7]); set role service_role");
  assert.equal((await call('create',pedido('retirada',0))).code,'FORA_DO_HORARIO');
  await rpc('setActive',{ativo:false});
  assert.equal((await call('create',pedido('retirada',0))).code,'CATALOGO_PAUSADO');
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,70);
  assert.equal((await call('create',p)).pedido.taxaEntrega,599);
});
