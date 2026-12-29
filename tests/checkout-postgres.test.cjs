const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const sql=nome=>readFileSync(__dirname+'/../supabase/migrations/'+nome+'.sql','utf8');

test('duas conexões locais, contato privado, disputa, rollback e retomada', {skip:process.env.REI_PG_DESCARTAVEL!=='1'},async t=>{
  assert.equal(process.env.PGHOST,'127.0.0.1');
  assert.equal(process.env.PGUSER,'teste');
  const {Client}=require('pg');
  const {criarManipulador}=require('../supabase/functions/rei-catalogo-pedidos/index.ts');
  const base=new Client();
  await base.connect();
  const nome='teste_'+randomUUID().replaceAll('-','');
  await base.query('create database '+nome);
  const a=new Client({database:nome}),b=new Client({database:nome});
  await Promise.all([a.connect(),b.connect()]);
  t.after(async()=>{await Promise.all([a.end(),b.end()]);await base.end()});
  assert.notEqual(a.processID,b.processID);
  a.exec=async s=>{
    if(s.startsWith('create role')&&(await a.query("select 1 from pg_roles where rolname='service_role'")).rowCount)
      s=s.slice(s.indexOf('create table public.estado'));
    return a.query(s);
  };
  const auth=require('./sessao-checkout-fixture.cjs')(b,sql);
  const {call}=await require('./fila-fixture.cjs')(a,criarManipulador,auth);
  await auth.instalar();
  await auth.testarPDV();
  await a.query('reset role');
  for(const m of ['20261214010000_rei_catalogo_referencia_diaria','20261228193000_rei_checkout_privado','20261228234500_rei_checkout_vinculo']) await a.query(sql(m));
  for(const role of ['anon','authenticated']){
    await a.query('set role '+role);
    for(const tabela of ['rei_checkout_contatos','rei_checkout_vinculos','rei_checkout_retirada']){
      await assert.rejects(a.query('select * from app_internal.'+tabela),{code:'42501'});
    }
    await assert.rejects(a.query("select public.rei_catalogo_fila('list','{}')"),{code:'42501'});
    for(const fn of ['public.rei_catalogo_fila(text,jsonb)','app_internal.rei_fila_antes_checkout(text,jsonb)',
      'app_internal.rei_checkout_validar_vinculo()','app_internal.rei_numero_br(text)']){
      assert.equal((await a.query("select has_function_privilege(current_user,$1,'execute') ok",[fn])).rows[0].ok,false,fn);
    }
    await a.query('reset role');
  }
  await a.query('set role service_role');
  const requestId=randomUUID(),contato={nome:'João Pinto',telefone:'11987654321'};
  const chaves={requestId,chaveRetomada:randomUUID()};
  const dados={...chaves,contato,modalidade:'retirada',taxaEntregaEsperada:0,
    itens:[{produtoId:'suco',quantidade:2,adicionais:[]}],totalEsperado:1000};
  await a.query('begin');
  const perdido=await call('checkout',dados);
  assert.equal(perdido.status,200);
  await a.query('rollback');
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,72);
  const r=await call('checkout',dados);
  assert.deepEqual(await call('checkout',dados),r);
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,70);
  for(const mudanca of [{contato:{...contato,nome:'Ana'}},{modalidade:'entrega',contato:{...contato,endereco:'Rua Exemplo'}}])
    assert.notEqual((await call('checkout',{...dados,...mudanca})).status,200);
  const resumo=await call('recoverCheckout',chaves);
  assert.equal(resumo.referencia,r.pedido.referencia);
  assert.equal(resumo.totalComEntrega,1000);
  assert.doesNotMatch(JSON.stringify(resumo),/João|987654321|"itens"|cliente|comprador|token|contato/i);
  assert.deepEqual(await call('recoverCheckout',{requestId,chaveRetomada:randomUUID()}),{status:200,estado:'ausente'});
  await b.query("update app_internal.rei_checkout_contatos set criado_em=now()-interval '61 minutes'");
  assert.deepEqual(await call('recoverCheckout',chaves),{status:200,estado:'expirado'});
  assert.equal((await call('checkout',dados)).code,'RETOMADA_ENCERRADA');
  assert.equal((await call('catalog')).produtos[0].quantidadeDisponivel,70);
  const claim={id:requestId,claimToken:randomUUID(),versaoCheckout:1};
  for(const perfil of ['','atendente','alheio','expirado']) assert.ok((await call('claim',claim,perfil)).status>=400);
  assert.equal((await call('claim',{...claim,versaoCheckout:0},'gerente')).status,403);
  for(const perfil of ['','atendente','alheio','expirado']){
    const negado=await call('renew',{...claim,gerenteCheckout:true},perfil);
    assert.ok([401,403].includes(negado.status));
    assert.doesNotMatch(JSON.stringify(negado),/João|987654321|telefone|Bearer|endereco|session/i);
    assert.ok([401,403].includes((await call('setPickup',{},perfil)).status));
  }
  await b.query('update app_internal.rei_pdv_equipe set ativo=false where usuario_id=$1',[auth.contas.gerente]);
  assert.equal((await call('claim',claim,'gerente')).status,401);
  await b.query('update app_internal.rei_pdv_equipe set ativo=true where usuario_id=$1',[auth.contas.gerente]);
  const recebido=(await call('claim',claim,'gerente')).pedido;
  assert.equal(recebido.comprador.telefone,'5511987654321');
  assert.doesNotMatch(JSON.stringify(await call('list',{},'atendente')),/João|987654321/);
  const renovado=await call('renew',claim,'gerente');
  assert.equal(renovado.pedido.comprador.telefone,recebido.comprador.telefone);
  // Mesmo JWT ainda válido. O servidor deve reavaliar a autorização em cada renovação.
  for(const [coluna,bloqueio,restaurar] of [
    ['banned_until',"now()+interval '1 hour'",'null'],['deleted_at','now()','null'],
    ['email_confirmed_at','null','now()'],['is_anonymous','true','false']]){
    const alterar=valor=>b.query('update auth.users set '+coluna+'='+valor+' where id=$1',[auth.contas.gerente]);
    await alterar(bloqueio);
    const res=await call('renew',claim,'gerente');
    assert.equal(res.status,401,coluna);
    assert.doesNotMatch(JSON.stringify(res),/João|987654321/);
    await alterar(restaurar);
  }
  await b.query("update app_internal.rei_pdv_equipe set perfil='atendente' where usuario_id=$1",[auth.contas.gerente]);
  assert.equal((await call('renew',claim,'gerente')).status,403);
  await b.query("update app_internal.rei_pdv_equipe set perfil='gerente' where usuario_id=$1",[auth.contas.gerente]);
  assert.equal((await call('renew',claim,'gerente')).status,200);
  await a.query('reset role');
  const estado=async db=>(await db.query("select dados from public.estado where id='atual'")).rows[0].dados;
  const original=await estado(a);
  const ficha={...recebido.comprador,id:randomUUID(),numero:1,codigoCliente:1,enderecos:[]};
  const venda={id:requestId,catalogoReferencia:recebido.referencia,catalogoPosse:recebido.provaPosse,
    tipo:'retirada',clienteId:ficha.id,clienteNumero:1,cliente:ficha.nome,
    conferencia:{remetente:contato.telefone,conferi:true,compartilhado:false,acao:'criar'}};
  const gravar=(db,p=venda)=>db.query("update public.estado set dados=$1 where id='atual' and dados=$2",
    [{porLoja:{l1:{...original.porLoja.l1,pedidos:[p],clientes:[ficha],proximoNumeroCliente:2}}},original]);
  await auth.usar(a,'atendente');
  await assert.rejects(gravar(a),/CONFERIR_REMETENTE/);
  for(const db of [a,b]) await auth.usar(db,'gerente');
  await assert.rejects(gravar(a,{...venda,conferencia:null}),/CONFERIR_REMETENTE/);
  await assert.rejects(gravar(a,{...venda,clienteId:'outro'}),/REVISAR_FICHA/);
  await a.query('begin');await gravar(a);await a.query('rollback');
  assert.deepEqual(await estado(b),original);
  await a.query('begin');await gravar(a);
  const segunda=gravar(b);
  const travada=await a.query('select pg_blocking_pids($1) as p from pg_sleep(0.1)',[b.processID]);
  assert.ok(travada.rows[0].p.includes(a.processID));
  await a.query('commit');
  assert.equal((await segunda).rowCount,0);
  assert.equal((await gravar(b)).rowCount,0);
  const l=(await estado(b)).porLoja.l1;
  assert.deepEqual(l.clientes,[ficha]);
  assert.equal(l.pedidos.length,1);
  assert.equal(l.pedidos[0].conferencia,undefined);
  assert.deepEqual((await b.query('select cliente from app_internal.rei_checkout_vinculos')).rows,[{cliente:ficha.id}]);

  await a.query('set role service_role');
  assert.equal((await call('recoverCheckout',chaves)).estado,'encerrado');
  const historico=await call('history',{},'gerente');
  assert.ok(historico.pedidos.some(p=>p.situacao==='Confirmado'));
  assert.doesNotMatch(JSON.stringify(historico),/João|987654321/);
  for(const acao of ['claim','renew']){
    const fechado=await call(acao,claim,'gerente');
    assert.doesNotMatch(JSON.stringify(fechado),/João|987654321|comprador/,'contato após confirmação');
  }
  await a.query('reset role');

  // Novo pedido com outra grafia do nome e o mesmo telefone.
  const outro=randomUUID();
  await a.query('set role service_role');
  const segundo=await call('checkout',{...dados,requestId:outro,contato:{...contato,nome:'João Pnto'}});
  assert.equal(segundo.status,200);
  const proximo=(await call('claim',{...claim,id:outro,claimToken:randomUUID()},'gerente')).pedido;
  await a.query('reset role');
  const proxima={...venda,id:outro,catalogoReferencia:proximo.referencia,catalogoPosse:proximo.provaPosse};
  const salvar=(pedido,clientes)=>a.query("update public.estado set dados=$1 where id='atual'",
    [{porLoja:{l1:{...l,pedidos:[...l.pedidos,pedido],clientes}}}]);
  await assert.rejects(salvar(proxima,[ficha,{...ficha,id:randomUUID(),numero:2}]),/REVISAR_FICHA/);
  const decisao={...venda.conferencia,acao:'vincular',clienteId:ficha.id,mesmaPessoa:true};
  proxima.conferencia=decisao;
  await assert.rejects(salvar(proxima,[{...ficha,nome:'João Pnto'}]),/REVISAR_FICHA/);
  await assert.rejects(salvar({...proxima,conferencia:{...decisao,compartilhado:true}},[ficha]),/CONFERIR_REMETENTE/);
  await assert.rejects(salvar({...proxima,conferencia:{...decisao,remetente:'11922223333'}},[ficha]),/CONFERIR_REMETENTE/);
  await salvar(proxima,[ficha]);
  assert.deepEqual((await estado(b)).porLoja.l1.clientes,[ficha]);
  assert.deepEqual((await b.query('select criado from app_internal.rei_checkout_vinculos order by criado')).rows,[{criado:false},{criado:true}]);
});
