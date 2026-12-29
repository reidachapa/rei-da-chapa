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
  const {call,rpc}=await require('./fila-fixture.cjs')(db,criarManipulador);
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
  await db.exec('reset role');
  await db.exec(await readFile(resolve(__dirname,'../supabase/migrations/20261228193000_rei_checkout_privado.sql'),'utf8'));
  await db.exec(await readFile(resolve(__dirname,'../supabase/migrations/20261228234500_rei_checkout_vinculo.sql'),'utf8'));
  await db.exec('set role service_role');
  const local={endereco:'Rua Exemplo 10',maps:'https://www.google.com/maps/place/Teste'};
  assert.equal((await call('setPickup',{local},'atendente')).status,403);
  await call('setPickup',{local},'gerente');
  assert.deepEqual((await call('deliveryQuote')).retirada,local);
  const contato={nome:'João Pinto',telefone:'(11) 98765-4321'};
  const cesta={...pedido('entrega',999),contato:{...contato,endereco:'Rua Teste 1',recebedor:'Ana'},
    itens:[{produtoId:'suco',quantidade:6,adicionais:[]}],totalEsperado:3000};
  await gravar(diaTodo(1499),(await call('deliverySettings',{},'gerente')).revisao);
  assert.equal((await call('checkout',cesta)).code,'TARIFA_ALTERADA');
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,70);
  const contatos=async()=> (await db.query('select declarado from app_internal.rei_checkout_contatos')).rows;
  assert.deepEqual(await contatos(),[]);
  cesta.taxaEntregaEsperada=1499;
  const recibo=await call('checkout',cesta);
  assert.equal(recibo.pedido.totalComEntrega,4499);
  assert.deepEqual(await call('checkout',cesta),recibo);
  assert.doesNotMatch(JSON.stringify(recibo),/João|98765|Rua Teste|Ana/);
  assert.deepEqual(await contatos(),[{declarado:{...cesta.contato,telefone:'5511987654321'}}]);
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,64);
  const buscar={...pedido('retirada',0),contato};
  const retirada=await call('checkout',buscar);
  assert.deepEqual(retirada.pedido.retirada,local);
  await call('setPickup',{local:{...local,endereco:'Rua Mudou 20'}},'gerente');
  assert.deepEqual(await call('checkout',buscar),retirada);
  await db.exec("reset role; update public.rei_catalogo_aviso set horarios_semanais=array_fill('fechado'::text,array[7]); set role service_role");
  assert.equal((await call('create',pedido('retirada',0))).code,'FORA_DO_HORARIO');
  await rpc('setActive',{ativo:false});
  assert.equal((await call('create',pedido('retirada',0))).code,'CATALOGO_PAUSADO');
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,63);
  assert.equal((await call('create',p)).pedido.taxaEntrega,599);
});
