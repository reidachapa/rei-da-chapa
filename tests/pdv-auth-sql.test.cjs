const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const pglite = process.env.REI_PGLITE_MODULE;
const gerente = 'f4e3fa68-562e-41d5-ad03-0a8744f7ad26';
const atendente = 'a4b40d1e-e938-4a8b-8e17-4021c9605de0';
const desconhecido = '68b8b29b-15fe-4849-a473-f8e2e3b70413';
const pedido = '538ade12-b935-4bdb-8d9c-6f8b7074e342';

test('autenticação por senha, perfis e corte do PDV no PostgreSQL local', { skip: !pglite }, async (t) => {
  const { PGlite } = await import(pathToFileURL(pglite).href);
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth;
    CREATE TABLE auth.users (
      id uuid PRIMARY KEY, email_confirmed_at timestamptz, deleted_at timestamptz,
      banned_until timestamptz, is_anonymous boolean DEFAULT false
    );
    CREATE TYPE auth.factor_type AS ENUM ('totp','phone');
    CREATE TYPE auth.factor_status AS ENUM ('unverified','verified');
    CREATE TABLE auth.mfa_factors (user_id uuid, factor_type auth.factor_type, status auth.factor_status);
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claims', true), '')::jsonb
    $$;
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (auth.jwt()->>'sub')::uuid $$;
    CREATE TABLE public.estado (id text PRIMARY KEY, dados jsonb, atualizado_em timestamptz DEFAULT now());
    ALTER TABLE public.estado ENABLE ROW LEVEL SECURITY;
    CREATE POLICY acesso_total ON public.estado FOR ALL USING (true) WITH CHECK (true);
    INSERT INTO public.estado (id,dados) VALUES
      ('atual','{"porLoja":{"l1":{"produtos":[],"pedidos":[],"historico":[]}}}'),
      ('backup_teste','{"resumo":"teste"}'), ('rascunho_compra_v1:test','{}');
    GRANT ALL ON public.estado TO service_role;
    CREATE SCHEMA storage;
    CREATE TABLE storage.buckets (id text PRIMARY KEY,name text,public boolean,file_size_limit integer,allowed_mime_types text[]);
    CREATE TABLE storage.objects (bucket_id text,metadata jsonb);
    INSERT INTO storage.objects VALUES ('rei-catalogo-fotos','{"size":12}');
  `);
  const migrar = async (nome) => db.exec(await readFile(resolve(__dirname, '../supabase/migrations', nome), 'utf8'));
  for (const nome of [
    '20261113171336_shared_print_queue.sql',
    '20261113172918_print_queue_retry_order.sql',
    '20261113174019_print_queue_single_claim.sql',
    '20261113174731_print_queue_single_inflight.sql',
    '20261113210000_restrict_unused_anon_privileges.sql',
    '20261114043751_global_order_sequence_and_queue_cancel.sql',
    '20261114044013_order_sequence_rpc_invoker.sql',
    '20261125013701_rei_tamanho_banco_bytes.sql',
    '20261125020000_rei_fotos_catalogo.sql',
    '20261203163250_rei_catalogo_pedidos.sql',
    '20261203163347_rei_pdv_autenticacao.sql',
    '20261204084444_rei_pdv_senha_gerente.sql',
  ]) await migrar(nome);
  await db.exec(`
    GRANT INSERT, DELETE ON public.estado TO anon, authenticated;
    GRANT SELECT, INSERT, UPDATE, DELETE ON public.fila_impressao TO service_role;
    GRANT SELECT, INSERT, UPDATE ON public.fila_impressao_estacoes TO service_role;
    GRANT EXECUTE ON FUNCTION public.rei_uso_fotos_catalogo(), app_internal.rei_uso_fotos_catalogo() TO service_role;
  `);
  for (const perfil of ['gerente', 'atendente']) {
    const id = perfil === 'gerente' ? gerente : atendente;
    await db.query('INSERT INTO auth.users (id,email_confirmed_at) VALUES ($1,now())', [id]);
  }
  await db.query('INSERT INTO auth.users (id,email_confirmed_at) VALUES ($1,now())', [desconhecido]);

  const papel = async (role, id, aal, metodo = 'mfa/totp') => {
    await db.exec('RESET ROLE');
    const amr = aal === 'aal2' ? [{ method: 'password' }, { method: metodo }] : [];
    await db.query("SELECT set_config('request.jwt.claims', $1, false)", [JSON.stringify({ role, sub: id, aal, amr })]);
    if (role) await db.exec('SET ROLE ' + role);
  };
  const resposta = async (sql, args = []) => (await db.query(sql, args)).rows[0].resposta;
  const sessao = () => resposta('SELECT public.rei_pdv_sessao() AS resposta');
  const corte = () => db.exec('SELECT app_internal.rei_pdv_exigir_login()');
  const catalogo = (acao, dados = {}) => resposta('SELECT public.rei_catalogo_fila($1,$2::jsonb) AS resposta', [acao, JSON.stringify(dados)]);

  await t.test('legado continua até o corte e o corte exige ao menos um gerente confirmado', async () => {
    await papel('anon');
    assert.deepEqual(await sessao(), { exigido: false, perfil: null, verificado: false });
    assert.equal((await db.query('SELECT id FROM public.estado')).rows.length, 3);
    assert.equal((await db.query("SELECT * FROM public.reservar_numero_pedido('l1','legado')")).rows.length, 1);
    await assert.rejects(corte(), { code: '42501' });
    await papel();
    await assert.rejects(corte(), { code: '23514' });
    await papel('service_role');
    assert.deepEqual(await catalogo('settings'), { ativo: false });
    await assert.rejects(catalogo('setActive', { ativo: true }), { code: '23514', message: 'PDV_ACESSO_ABERTO' });
    await assert.rejects(corte(), { code: '42501' });
  });

  await t.test('o corte funciona com gerente confirmado sem TOTP e revoga acesso anônimo', async () => {
    await papel();
    await db.query("INSERT INTO app_internal.rei_pdv_equipe (usuario_id,perfil) VALUES ($1,'gerente'),($2,'atendente')", [gerente, atendente]);
    await corte();
    await papel('anon');
    assert.deepEqual(await sessao(), { exigido: true, perfil: null, verificado: false });
    for (const tabela of [
      'public.estado', 'public.fila_impressao', 'public.fila_impressao_estacoes',
      'app_internal.pedido_contadores', 'app_internal.pedido_reservas_numero',
    ]) await assert.rejects(db.query('SELECT * FROM ' + tabela), { code: '42501' });
    await assert.rejects(db.query("SELECT public.reservar_numero_pedido('l1','anonimo')"), { code: '42501' });
    await assert.rejects(db.query('SELECT public.rei_uso_fotos_catalogo()'), { code: '42501' });
    await papel('service_role');
    assert.deepEqual(await catalogo('setActive', { ativo: true }), { ativo: true });
    assert.deepEqual((await catalogo('snapshot')).dados.porLoja.l1.produtos, []);
    assert.equal((await db.query('SELECT id FROM public.estado')).rows.length, 3);
    assert.deepEqual(await resposta('SELECT public.rei_uso_fotos_catalogo() AS resposta'), { arquivos: 1, bytes: 12 });
  });

  await t.test('senha e perfil ativo liberam sem MFA; usuário não aprovado segue bloqueado', async () => {
    for (const [id, aal, perfil, verificado, metodo] of [
      [gerente, 'aal1', 'gerente', true], [gerente, 'aal2', 'gerente', true, 'mfa/phone'], [atendente, 'aal1', 'atendente', true], [desconhecido, 'aal2', null, false],
    ]) {
      await papel('authenticated', id, aal, metodo);
      assert.deepEqual(await sessao(), { exigido: true, perfil, verificado });
      assert.equal((await db.query('SELECT * FROM public.estado')).rows.length, verificado ? (perfil === 'gerente' ? 3 : 1) : 0);
      assert.equal((await db.query("UPDATE public.estado SET atualizado_em = now() WHERE id = 'atual' RETURNING id")).rows.length, verificado ? 1 : 0);
      if (verificado) {
        assert.equal((await db.query("SELECT * FROM public.reservar_numero_pedido('l1',$1)", ['senha-'+id])).rows.length, 1);
      } else {
        await assert.rejects(db.query("SELECT public.reservar_numero_pedido('l1','sem-acesso')"), { code: '42501' });
        await assert.rejects(db.query("SELECT public.fila_impressao_reservar_estacao('l1','sem-acesso','Negado')"), { code: '42501' });
      }
      if (perfil === 'gerente') {
        await db.query("INSERT INTO public.estado (id,dados) VALUES ('backup_teste_perfil','{}')");
        assert.equal((await db.query("DELETE FROM public.estado WHERE id='backup_teste_perfil' RETURNING id")).rows.length, 1);
        assert.deepEqual(await resposta('SELECT public.rei_uso_fotos_catalogo() AS resposta'), { arquivos: 1, bytes: 12 });
      } else {
        await assert.rejects(db.query("INSERT INTO public.estado (id,dados) VALUES ('backup_negado','{}')"), { code: '42501' });
        await assert.rejects(db.query('SELECT public.rei_uso_fotos_catalogo()'), { code: '42501' });
        await assert.rejects(db.query('SELECT public.rei_tamanho_banco_bytes()'), { code: '42501' });
      }
    }
  });

  await t.test('perfis mantêm a operação e gerente segue sendo necessário para backups e dados extras', async () => {
    await papel('authenticated', atendente, 'aal1');
    assert.deepEqual(await sessao(), { exigido: true, perfil: 'atendente', verificado: true });
    assert.deepEqual((await db.query('SELECT id FROM public.estado')).rows, [{ id: 'atual' }]);
    assert.equal((await db.query('UPDATE public.estado SET atualizado_em = now() RETURNING id')).rows.length, 1);
    assert.equal((await db.query("SELECT * FROM public.reservar_numero_pedido('l1',$1)", [pedido])).rows.length, 1);
    assert.equal((await db.query("SELECT * FROM public.fila_impressao_reservar_estacao('l1','atendente','Impressora')")).rows[0].reservada, true);
    await assert.rejects(db.query('SELECT public.rei_uso_fotos_catalogo()'), { code: '42501' });
    await papel('authenticated', gerente, 'aal1');
    assert.deepEqual(await sessao(), { exigido: true, perfil: 'gerente', verificado: true });
    assert.equal((await db.query('SELECT id FROM public.estado')).rows.length, 3);
    assert.equal((await db.query("DELETE FROM public.estado WHERE id='atual' RETURNING id")).rows.length, 0);
    await db.query("INSERT INTO public.estado (id,dados) VALUES ('backup_novo','{}')");
    assert.equal((await db.query("DELETE FROM public.estado WHERE id='backup_novo' RETURNING id")).rows.length, 1);
    assert.deepEqual(await resposta('SELECT public.rei_uso_fotos_catalogo() AS resposta'), { arquivos: 1, bytes: 12 });
    await assert.rejects(db.query('SELECT * FROM app_internal.rei_pdv_equipe'), { code: '42501' });
    await papel();
    await db.query("UPDATE app_internal.rei_pdv_equipe SET ativo=false WHERE usuario_id=$1", [gerente]);
    await papel('authenticated', gerente, 'aal2');
    assert.deepEqual(await sessao(), { exigido: true, perfil: null, verificado: false });
    assert.equal((await db.query('SELECT * FROM public.estado')).rows.length, 0);
  });
});

