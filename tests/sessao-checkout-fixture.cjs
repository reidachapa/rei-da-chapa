// Adaptadores locais de Auth/PostgREST. Nenhuma requisição externa.
const assert=require('node:assert/strict');
const {generateKeyPairSync,sign,verify,randomUUID}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {criar}=require('../pdv-auth.js');
module.exports=function autenticacao(db,sql){
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const contas={gerente:randomUUID(),atendente:randomUUID()};
  const agora=()=>Math.floor(Date.now()/1000);
  const b64=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
  const iss='http://127.0.0.1:48484/auth/v1';
  function emitir(sub,exp=agora()+90){
    const msg=b64({alg:'RS256',typ:'JWT'})+'.'+b64({iss,sub,role:'authenticated',aud:'authenticated',exp});
    return msg+'.'+sign('RSA-SHA256',Buffer.from(msg),privateKey).toString('base64url');
  }
  const tokens={gerente:emitir(contas.gerente),atendente:emitir(contas.atendente),alheio:emitir(randomUUID()),
    expirado:emitir(contas.gerente,agora()-10)};
  const token=p=>tokens[p]||'';
  const identificar=(jwt)=>{
    const [h,p,s]=jwt.split('.');
    if(!s||!verify('RSA-SHA256',Buffer.from(h+'.'+p),publicKey,Buffer.from(s,'base64url')))return null;
    const info=JSON.parse(Buffer.from(p,'base64url'));
    return info.exp>agora()&&info.iss===iss&&info.aud==='authenticated'?info:null;
  };
  async function sessao(header){
    const claims=identificar(header.slice(7));
    if(!claims)return new Response(null,{status:401});
    await db.query('begin;set local role authenticated');
    try{
      await db.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(claims)]);
      return Response.json((await db.query('select public.rei_pdv_sessao() r')).rows[0].r);
    }finally{await db.query('rollback')}
  }
  async function instalar(){
    await db.query(`create schema auth;
      create table auth.users(id uuid primary key,email_confirmed_at timestamptz,deleted_at timestamptz,is_anonymous boolean,banned_until timestamptz);
      create function auth.uid() returns uuid language sql as $$
        select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid
      $$;`);
    const auth=sql('20261203163347_rei_pdv_autenticacao');
    const acesso=sql('20261204084444_rei_pdv_senha_gerente');
    await db.query(auth.split('create function app_internal.rei_pdv_sessao()')[0]);
    await db.query(acesso.split('create or replace function app_internal.rei_pdv_exigir_login()')[0]);
    await db.query(auth.slice(auth.indexOf('create function public.rei_pdv_sessao()'),auth.indexOf('revoke truncate')).replace('create function public.rei_pdv_sessao','create or replace function public.rei_pdv_sessao'));
    await db.query('update app_internal.rei_pdv_configuracao set exigido=true');
    for(const [perfil,id] of Object.entries(contas)){
      await db.query('insert into auth.users(id,email_confirmed_at) values($1,now())',[id]);
      await db.query('insert into app_internal.rei_pdv_equipe(usuario_id,perfil) values($1,$2)',[id,perfil]);
    }
  }
  async function usar(con,perfil){
    const claims=identificar(token(perfil));
    assert.ok(claims);
    await con.query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(claims)]);
  }
  async function testarPDV(){
    function cliente(perfil){
      const getSession=async()=>({data:{session:{access_token:token(perfil),user:{id:contas[perfil]}}}});
      return {auth:{getSession,onAuthStateChange(){},signOut:async()=>{},
        signInWithPassword:async({email})=>{perfil=email.split('@')[0];return getSession()}},
        rpc:async nome=>{
          if(nome==='rei_pdv_sessao')return {data:await (await sessao('Bearer '+token(perfil))).json()};
          assert.equal(nome,'rei_estado_salvar_com_vendas');
          return {data:perfil};
        }};
    }
    const pdvAuth=criar({cliente:cliente('atendente'),criarClienteGerente:()=>cliente('atendente'),
      adotado:()=>true,adotar(){},liberar:()=>true,bloquear(){},mostrar(){}});
    await pdvAuth.atualizar();
    assert.equal(pdvAuth.perfil(),'atendente');
    assert.equal((await pdvAuth.entrarGerente('atendente@localhost','teste')).ok,false);
    assert.equal((await pdvAuth.entrarGerente('gerente@localhost','teste')).ok,true);
    const html=readFileSync(__dirname+'/../index.html','utf8');
    const entrada=html.slice(html.indexOf('window.catalogoPedidosPDV=window.CatalogoPedidosPDV'));
    const pegar=Function('window','souGerente','return '+entrada.match(/token:(.*),\n/)[1])({pdvAuth},()=>true);
    assert.equal(identificar(await pegar()).sub,contas.gerente);
    assert.equal(identificar(await pdvAuth.token()).sub,contas.atendente);
    const trecho=html.slice(html.indexOf('if(dados.porLoja?.l1?.pedidos?.some'),html.indexOf("}else gravacao=await supa.rpc('rei_estado_salvar_com_vendas'"));
    const salvar=Function('window','souGerente','return async()=>{let gravacao,parametros={},dados={porLoja:{l1:{pedidos:[{conferencia:{},catalogoReferencia:"ref"}]}}};'+trecho+'}return gravacao.data}')({pdvAuth},()=>true);
    assert.equal(await salvar(),'gerente');
    await pdvAuth.sairGerente();
    await assert.rejects(salvar,/gerente/);
  }
  return {instalar,usar,contas,token,sessao,testarPDV};
};
