// Executar exclusivamente no cluster descartável de testes.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {randomUUID}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {execFileSync}=require('node:child_process');
const preparar=require('./fila-fixture.cjs');
const sql=nome=>fs.readFileSync(path.join(__dirname,'../supabase/migrations',nome+'.sql'),'utf8');
const privada='20261228193000_rei_checkout_privado',vinculo='20261228234500_rei_checkout_vinculo';

test('transição local v13 → checkout → v13, com pedidos em andamento', {skip:process.env.REI_PG_DESCARTAVEL!=='1'},async t=>{
  assert.equal(process.env.PGHOST,'127.0.0.1');
  assert.equal(process.env.PGUSER,'teste');
  const {Client}=require('pg');
  const base=new Client();
  await base.connect();
  const database='troca_'+randomUUID().replaceAll('-','');
  await base.query('create database '+database);
  const a=new Client({database}),b=new Client({database});
  await Promise.all([a.connect(),b.connect()]);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'rei-v13-'));
  t.after(async()=>{await Promise.all([a.end(),b.end(),base.end()]);fs.rmSync(dir,{recursive:true,force:true})});
  for(const nome of ['catalogo.ts','index.ts']){
    const versao=execFileSync('git',['show','76739fcf05ebdbe811d2b2c43515f6bbb119ab9c:supabase/functions/rei-catalogo-pedidos/'+nome]);
    fs.writeFileSync(path.join(dir,nome),versao);
  }
  a.exec=async s=>{
    if(s.startsWith('create role')&&(await a.query("select 1 from pg_roles where rolname='service_role'")).rowCount)
      s=s.slice(s.indexOf('create table public.estado'));
    return a.query(s);
  };
  const auth=require('./sessao-checkout-fixture.cjs')(b,sql);
  const {call,rpc}=await preparar(a,require('../supabase/functions/rei-catalogo-pedidos/index.ts').criarManipulador,auth);
  const antigo=preparar.conectar(require(path.join(dir,'index.ts')).criarManipulador,rpc,auth).call;
  await auth.instalar();
  for(const m of ['20261213052000_rei_catalogo_montagens','20261213060000_rei_catalogo_fardos',
    '20261214010000_rei_catalogo_referencia_diaria','20261223000000_rei_combos'])await b.query(sql(m));
  const cesta=()=>({requestId:randomUUID(),modalidade:'retirada',taxaEntregaEsperada:0,
    itens:[{produtoId:'suco',quantidade:1,adicionais:[]}],totalEsperado:500});
  const compra=()=>({...cesta(),chaveRetomada:randomUUID(),contato:{nome:'Bia Teste',telefone:'11900000000'}});
  const posse=p=>({id:p.requestId,claimToken:randomUUID(),versaoCombo:1,versaoMontagem:1,versaoFardo:1});
  const consultar=async q=>(await b.query(q)).rows;
  const saldo=async()=> (await antigo('catalog')).produtos[0].quantidadeDisponivel;
  const snapshot=async()=>consultar(`select (select jsonb_agg(e) from public.estado e) estado,
    (select jsonb_agg(p order by id) from app_internal.rei_catalogo_pedidos p) fila,
    (select jsonb_agg(n) from app_internal.rei_catalogo_numeracao_diaria n) numeros,
    (select jsonb_agg(s) from app_internal.rei_catalogo_selecao s) marcas,
    (select jsonb_agg(c) from app_internal.rei_combos c) combos`);
  const um=cesta(),dois=cesta(),token=posse(dois);
  const recibo=await antigo('create',um);
  assert.equal(recibo.status,200);
  assert.equal((await antigo('create',dois)).status,200);
  assert.equal((await antigo('claim',token,'atendente')).status,200);
  assert.equal(await saldo(),70);
  const legado=cesta();
  assert.equal((await antigo('create',legado)).status,200);
  assert.equal((await antigo('discard',{id:legado.requestId},'gerente')).status,200);
  const antes=await snapshot();
  const novo=compra();
  assert.notEqual((await antigo('checkout',novo)).status,200);
  assert.notEqual((await call('checkout',novo)).status,200,'Edge nova + fila v13 deve recusar sem reservar');
  assert.deepEqual(await snapshot(),antes);
  await b.query(sql(privada));
  assert.notEqual((await call('checkout',novo)).status,200,'falta o trigger do vínculo');
  assert.deepEqual(await snapshot(),antes);
  await assert.rejects(b.query(sql(vinculo).replace("commit;", "select 1/0; commit;")),/division by zero/);
  await b.query("rollback");
  assert.deepEqual(await snapshot(),antes);
  assert.equal((await call("checkout",novo)).status,409);
  await b.query(sql(vinculo));
  assert.deepEqual(await snapshot(),antes);
  assert.deepEqual(await antigo('create',um),recibo);
  assert.equal((await antigo('renew',token,'atendente')).status,200);
  assert.equal((await call('create',cesta())).status,200);
  assert.equal(await saldo(),69);
  const recebido=await call('checkout',novo);
  assert.equal(recebido.status,200);
  assert.equal(await saldo(),68);
  const codigo=posse(novo);
  assert.equal((await antigo('claim',codigo,'gerente')).status,403);
  assert.equal((await call('claim',codigo,'atendente')).status,403);
  assert.equal((await call('claim',{...codigo,versaoCheckout:1},'gerente')).pedido.comprador.nome,novo.contato.nome);
  assert.equal((await call('checkout',novo)).pedido.id,recebido.pedido.id);
  const dados=()=>consultar('select * from app_internal.rei_checkout_contatos');
  const contatos=await dados(),durante=await snapshot();
  assert.equal(contatos.length,1);
  const pausa=fs.readFileSync(path.join(__dirname,'../supabase/rollback/pausar_checkout.sql'),'utf8');
  await b.query(pausa);
  assert.equal((await call('checkout',compra())).status,409);
  assert.equal((await antigo('discard',{id:novo.requestId},'gerente')).status,403);
  assert.deepEqual(await snapshot(),durante);
  const {requestId,chaveRetomada}=novo;
  const recuperado=await call('recoverCheckout',{requestId,chaveRetomada});
  assert.equal(recuperado.estado,'recebido');
  assert.doesNotMatch(JSON.stringify(recuperado),/Bia|11900000000/);
  assert.equal((await call('checkout',novo)).pedido.id,recebido.pedido.id);
  assert.equal((await call('renew',{...codigo,versaoCheckout:1},'gerente')).status,200);
  assert.equal((await antigo('renew',token,'atendente')).status,200);
  assert.equal(await saldo(),68);
  assert.equal((await antigo('create',cesta())).status,200);
  assert.equal(await saldo(),67);
  await b.query(pausa.replace('ativo=false','ativo=true'));
  assert.equal((await call('checkout',novo)).pedido.id,novo.requestId);
  assert.deepEqual(await dados(),contatos);
  assert.equal(await saldo(),67);
  for(const papel of ['anon','authenticated']){
    const tabelas=await consultar(`select relrowsecurity rls,has_table_privilege('${papel}',oid,'select,insert,update,delete') acesso
      from pg_class where relnamespace='app_internal'::regnamespace and relkind='r' and relname like 'rei_checkout_%'`);
    assert.equal(tabelas.length,5);
    assert.ok(tabelas.every(t=>t.rls&&!t.acesso));
  }
  assert.equal((await call('discard',{id:novo.requestId,versaoCheckout:1},'atendente')).status,403);
  // Novo intervalo fictício de atendimento no cluster descartável.
  await b.query("update app_internal.rei_catalogo_limites set faixa=faixa-interval '1 hour'");
  for(const expirar of [true,false]){
    const p=compra(), id=p.requestId;
    assert.equal((await call("checkout",p)).status,200);
    if(expirar){
      for(const [t,k] of [["rei_catalogo_pedidos","id"],["rei_checkout_contatos","pedido"]])
        await b.query("update app_internal."+t+" set criado_em=now()-interval '61 minutes' where "+k+"=$1",[id]);
    }else{
      const reservado=await saldo();
      for(let i=0;i<2;i++){
        assert.equal((await call("discard",{id,versaoCheckout:1,autor:randomUUID()},"gerente")).status,200);
        assert.equal(await saldo(),reservado+1);
      }
      assert.equal((await b.query("select estado from app_internal.rei_catalogo_pedidos where id=$1",[id])).rows[0].estado,'descartado');
    }
    const resposta=await call("claim",{...posse(p),versaoCheckout:1},"gerente");
    assert.equal(resposta.status,409);
    assert.ok(!resposta.pedido?.comprador,expirar?"expirado":"descartado");
    assert.equal((await b.query("select 1 from app_internal.rei_checkout_contatos where pedido=$1",[id])).rowCount,1);
  }
  for(const papel of ['','atendente','alheio','expirado'])
    assert.ok((await call('history',{gerenteCheckout:true},papel)).status>=400);
  const historico=await call('history',{},'gerente');
  assert.equal(historico.status,200);
  assert.ok(historico.pedidos.some(p=>p.situacao==='Encerrado' && p.autor===null));
  assert.ok(historico.pedidos.some(p=>p.situacao==='Expirado'));
  assert.equal(historico.pedidos.filter(p=>p.autor===auth.contas.gerente).length,1);
  assert.doesNotMatch(JSON.stringify(historico),/comprador|Bia|telefone|contato|endereco|token/i);
  assert.equal((await consultar('select * from app_internal.rei_checkout_descartes')).length,1);
  await assert.rejects(a.query('update app_internal.rei_checkout_descartes set instante=now()'),{code:'42501'});
  const pagina=await call('history',{antes:historico.pedidos[0].referencia},'gerente');
  assert.deepEqual(pagina.pedidos,historico.pedidos.slice(1));
  const ativo=compra(), chave={...posse(ativo),versaoCheckout:1};
  assert.equal((await call('checkout',ativo)).status,200);
  assert.equal((await call('claim',chave,'gerente')).status,200);
  await b.query("update app_internal.rei_catalogo_pedidos set criado_em=now()-interval '61 minutes' where id=$1",[chave.id]);
  assert.equal((await call('discard',{id:chave.id,versaoCheckout:1},'gerente')).status,409);
  assert.ok((await call('renew',chave,'gerente')).pedido.comprador);
  await b.query("update app_internal.rei_catalogo_pedidos set expira_em=now()-interval '1 second' where id=$1",[chave.id]);
  for(const op of ['renew','claim']){
    const r=await call(op,{...chave,claimToken:op==='claim'?randomUUID():chave.claimToken},'gerente');
    assert.equal(r.code,'ATENDIMENTO_EXPIRADO');
    assert.doesNotMatch(JSON.stringify(r),/Bia|11900000000/);
  }
  const {createClient}=require('@supabase/supabase-js'); // 2.120.0, igual ao PDV
  const origem='http://127.0.0.1:48484';
  for(const perfil of ['gerente','atendente']){
    const email=perfil+'@localhost.test',password=randomUUID();
    const cliente=createClient(origem,'local-fixture',{
      auth:{autoRefreshToken:false,persistSession:false,detectSessionInUrl:false},
      global:{fetch:async(input,init)=>{
        const req=new Request(input,init),url=new URL(req.url);
        assert.equal(url.origin,origem);
        if(url.pathname==='/auth/v1/token'){
          const cred=await req.json();
          assert.ok(cred.email===email&&cred.password===password);
          return Response.json({access_token:auth.token(perfil),token_type:'bearer',expires_in:90,
            refresh_token:randomUUID(),user:{id:auth.contas[perfil],aud:'authenticated',email}});
        }
        if(url.pathname==='/rest/v1/rpc/rei_pdv_sessao')return auth.sessao(req.headers.get('authorization'));
        if(url.pathname==='/auth/v1/logout')return new Response(null,{status:204});
        throw Error('Rota não simulada');
      }}
    });
    assert.equal((await cliente.auth.signInWithPassword({email,password})).error,null);
    const {data,error}=await cliente.rpc('rei_pdv_sessao');
    assert.equal(error,null);
    assert.equal(data.perfil,perfil);
    assert.equal(data.verificado,true);
    await cliente.auth.signOut({scope:'local'});
    assert.equal((await cliente.auth.getSession()).data.session,null);
  }
});
