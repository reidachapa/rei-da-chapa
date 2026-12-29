const {readFile}=require('node:fs/promises');
const {resolve}=require('node:path');
module.exports=async function preparar(db,criarManipulador,autenticacao) {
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
  return conectar(criarManipulador,rpc,autenticacao);
};
function conectar(criarManipulador,rpc,autenticacao) {
  const handler = criarManipulador({url:'http://127.0.0.1:48484',servico:'test',publica:'test',origens:[],
    rede:async (u,o) => {
      if(new URL(u).hostname!=='127.0.0.1')throw Error('Somente local');
      if (autenticacao && u.endsWith('/rei_pdv_sessao')) return autenticacao.sessao(o.headers.Authorization);
      if (u.endsWith('/rei_pdv_sessao')) return Response.json({verificado:true,perfil:o.headers.Authorization.includes('gerente')?'gerente':'atendente'});
      const {p_acao,p_dados}=JSON.parse(o.body);
      return Response.json(await rpc(p_acao,p_dados));
    }});
  async function call(action,props={},perfil='') {
    const r=await handler(new Request('http://127.0.0.1:48484',{method:'POST',headers:{
      'Content-Type':'application/json',...(perfil?{Authorization:'Bearer '+(autenticacao?autenticacao.token(perfil):perfil+'.teste.local')}:{})},
      body:JSON.stringify({action,...props})}));
    return {status:r.status,...await r.json()};
  }
  return {call,rpc};
};
module.exports.conectar=conectar;
