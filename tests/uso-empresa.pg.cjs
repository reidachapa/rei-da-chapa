// Banco descartável. Instale @electric-sql/pglite e execute com node.
const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const fs=require('node:fs');
(async()=>{
 const db=new PGlite();
 const loja={produtos:[{id:'s',nome:'Sabonete',custo:3,estoque:10-3}],
  carrinho:{'s|none|ings:':1},historico:[{custoTotal:9}],despesas:[{valor:30}],perdas:[]};
 await db.exec(`create role anon; create role authenticated; create schema app_internal; create schema auth;
 create function auth.uid() returns uuid language sql as $$select '11111111-1111-4111-8111-111111111111'::uuid$$;
 create function app_internal.rei_pdv_sessao() returns jsonb language sql as $$select '{"verificado":true,"perfil":"gerente"}'::jsonb$$;
 create table app_internal.rei_catalogo_pedidos(id uuid,estado text,reserva jsonb);
 create table app_internal.rei_vendas_historico(loja_id text,pedido_id text,dados jsonb);
 insert into app_internal.rei_catalogo_pedidos values(gen_random_uuid(),'pendente','{"prod:s":3}');
 create table public.estado(id text primary key,dados jsonb,atualizado_em timestamptz,rei_historico_revisao bigint);
 insert into estado values ('atual','${JSON.stringify({porLoja:{l1:loja}})}',now(),1)`);
 const reservas=fs.readFileSync('supabase/migrations/20261205203000_rei_catalogo_reservas.sql','utf8');
 await db.exec(reservas.slice(reservas.indexOf('create function app_internal.rei_catalogo_registrado'),reservas.indexOf('-- Confere a posse')));
 await db.exec(fs.readFileSync('supabase/migrations/20261215010000_rei_uso_empresa.sql','utf8'));
 const call=(n,id=1)=>db.query("select public.rei_uso_empresa($1,'l1','s',$2,3) as uso",['00000000-0000-4000-8000-00000000000'+id,n]);
 await assert.rejects(call(4),/Saldo/);
 await assert.rejects(call(0),/inválid/);
 const uso=(await call(2)).rows[0].uso;
 assert.equal(uso.valorTotal,6);
 assert.deepEqual((await call(2)).rows[0].uso,uso);
 await assert.rejects(call(1),/reutiliz/);
 await assert.rejects(call(2,2),/Saldo/);
 const row=(await db.query('select * from estado')).rows[0];
 loja.produtos[0].estoque=5;
 loja.produtos[0].ultimoUsoEmpresa=uso.id;
 assert.deepEqual(row.dados.porLoja.l1,loja);
 assert.deepEqual(row.rei_usos_empresa,[uso]);
 await db.close();
 console.log('OK estoque 5, CMV 9, uso 6, reservas 4, sem pagamento adicional');
})();
