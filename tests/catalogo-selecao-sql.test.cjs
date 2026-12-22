const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { resolve } = require('node:path');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const pglite = process.env.REI_PGLITE_MODULE;
const versao = '2026-12-04T12:00:00Z';
const dadosLoja = {
  porLoja: {
    l1: {
      produtos: [
        { id: 'suco', nome: 'Suco', categoria: 'Suco', estoque: 3, preco: 7.5, custo: 4 },
        { id: 'hamburguer', nome: 'Hambúrguer', categoria: 'Lanches', estoque: 2, preco: 15.5 },
        { id: 'pipoca', nome: 'Pipoca', categoria: 'Aperitivo', estoque: 0, preco: 2 },
        { id: 'bancada', nome: 'Bancada', categoria: 'Patrimônio', estoque: 3, preco: 200 },
        { id: 'ing_bacon', nome: 'Bacon', categoria: 'Lanches', isIng: true, estoque: 2, preco: 5 },
      ],
      ingredientes: [{ id: 'bacon', estoque: 2, custo: 3 }],
      paes: [{ id: 'brioche', estoque: 2, custo: 2 }],
      clientes: [{ nome: 'Cliente do PDV' }],
    },
    l2: { produtos: [{ id: 'fora', nome: 'Outra loja', categoria: 'Suco', estoque: 4, preco: 8 }] },
  },
};

test('seleção explícita do cardápio no PostgreSQL local', { skip: !pglite }, async (t) => {
  const { PGlite } = await import(pathToFileURL(pglite).href);
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.estado (id text PRIMARY KEY, dados jsonb, atualizado_em timestamptz);
    GRANT SELECT, UPDATE ON public.estado TO service_role;
  `);
  await db.query("INSERT INTO public.estado VALUES ('atual', $1::jsonb, $2)", [JSON.stringify(dadosLoja), versao]);
  const migrar = async (arquivo) => db.exec(await readFile(resolve(__dirname, '../supabase/migrations', arquivo), 'utf8'));
  await migrar('20261203163250_rei_catalogo_pedidos.sql');
  const rpc = async (acao, entrada = {}) => (await db.query(
    'SELECT public.rei_catalogo_fila($1, $2::jsonb) AS resposta', [acao, JSON.stringify(entrada)],
  )).rows[0].resposta;
  await db.exec('SET ROLE service_role');
  await rpc('setActive', { ativo: true });
  await db.exec('RESET ROLE');
  await migrar('20261204071304_rei_catalogo_selecao.sql');
  await db.exec('SET ROLE service_role');

  const snapshot = async () => (await rpc('snapshot')).dados.porLoja.l1;
  const pedido = (produtoId, revisao) => ({
    id: randomUUID(), assinatura: 'a'.repeat(64), fonte: 'b'.repeat(64), versao, revisao, total: 750,
    itens: [{ produtoId, nome: 'Suco', quantidade: 1, preco: 750, adicionais: [] }],
  });

  await t.test('começa vazio e somente a gestão recebe opções sanitizadas, inclusive zeradas', async () => {
    const selecao = await rpc('selection');
    assert.match(selecao.revisao, /^[0-9a-f-]{36}$/);
    assert.deepEqual(selecao.ids, []);
    assert.deepEqual((await snapshot()).produtos, []);
    assert.deepEqual(await rpc('gestaoSnapshot'), {
      ...selecao,
      produtos: [
        { id: 'hamburguer', nome: 'Hambúrguer', categoria: 'Lanches' },
        { id: 'pipoca', nome: 'Pipoca', categoria: 'Aperitivo' },
        { id: 'suco', nome: 'Suco', categoria: 'Suco' },
      ],
    });
    for (const papel of ['anon', 'authenticated']) {
      await db.exec('SET ROLE ' + papel);
      await assert.rejects(rpc('selection'), { code: '42501' });
      await assert.rejects(rpc('gestaoSnapshot'), { code: '42501' });
      await assert.rejects(rpc('setSelection', { ids: ['suco'], revisao: selecao.revisao }), { code: '42501' });
      await assert.rejects(db.query('SELECT * FROM app_internal.rei_catalogo_selecao'), { code: '42501' });
      await assert.rejects(db.query("SELECT app_internal.rei_catalogo_fila('snapshot','{}')"), { code: '42501' });
    }
    await db.exec('SET ROLE service_role');
  });

  await t.test('valida os IDs e impede que dois gerentes sobrescrevam a seleção', async () => {
    const inicial = await rpc('selection');
    for (const ids of [['suco', 'suco'], ['fora'], ['bancada'], ['ing_bacon'], [1], ['suco', 'ausente']]) {
      assert.equal((await rpc('setSelection', { ids, revisao: inicial.revisao })).code, 'SELECAO_INVALIDA');
    }
    assert.deepEqual(await rpc('selection'), inicial);
    const alteracoes = await Promise.all([
      rpc('setSelection', { ids: ['suco'], revisao: inicial.revisao }),
      rpc('setSelection', { ids: ['hamburguer'], revisao: inicial.revisao }),
    ]);
    const vencedora = alteracoes.find(alteracao => Array.isArray(alteracao.ids));
    assert(vencedora);
    assert.notEqual(vencedora.revisao, inicial.revisao);
    assert.equal(alteracoes.filter(alteracao => alteracao.code === 'SELECAO_DESATUALIZADA').length, 1);
    assert.deepEqual(await rpc('selection'), vencedora);
    assert.deepEqual((await snapshot()).produtos.map(p => p.id), vencedora.ids);
    assert.deepEqual(await rpc('setSelection', vencedora), vencedora);
  });

  await t.test('um produto removido invalida a cotação sem perder o recibo anterior', async () => {
    const antes = await rpc('selection');
    const selecionado = await rpc('setSelection', { ids: ['suco'], revisao: antes.revisao });
    const atual = await rpc('snapshot');
    assert.equal(atual.revisao, selecionado.revisao);
    assert.deepEqual(atual.ids, ['suco']);
    const primeira = pedido('suco', atual.revisao);
    const recibo = await rpc('create', primeira);
    assert.equal(recibo.id, primeira.id);
    const removido = await rpc('setSelection', { ids: ['pipoca'], revisao: selecionado.revisao });
    assert.deepEqual((await snapshot()).produtos.map(p => p.id), ['pipoca']);
    const { lerCatalogo } = await import('../supabase/functions/rei-catalogo-pedidos/catalogo.ts');
    assert.deepEqual(lerCatalogo((await rpc('snapshot')).dados, 'https://example.supabase.co').produtos, []);
    assert.equal((await rpc('create', pedido('suco', atual.revisao))).code, 'CATALOGO_DESATUALIZADO');
    assert.equal((await rpc('create', pedido('suco', removido.revisao))).code, 'CATALOGO_DESATUALIZADO');
    assert.deepEqual(await rpc('replay', primeira), recibo);
    assert.deepEqual(await rpc('create', primeira), recibo);
    await rpc('setActive', { ativo: false });
    assert.equal((await rpc('snapshot')).code, 'CATALOGO_PAUSADO');
    assert.deepEqual((await rpc('gestaoSnapshot')).ids, ['pipoca']);
  });

  await t.test('a gestão mostra livres, mantém zerados marcados e recusa novas inclusões zeradas', async () => {
    await db.exec(`reset role; alter table public.estado add column rei_historico_revisao bigint;
      create table app_internal.rei_vendas_historico(loja_id text,pedido_id text,dados jsonb);
      grant select on app_internal.rei_vendas_historico to service_role;`);
    const loja = structuredClone(dadosLoja);
    loja.porLoja.l1.produtos.push({ id:'prato', nome:'Prato', categoria:'Refeições', tipoCadastro:'refeicao', preco:12 });
    await db.query("update public.estado set dados=$1 where id='atual'",[JSON.stringify(loja)]);
    await migrar('20261205203000_rei_catalogo_reservas.sql');
    await migrar('20261205203500_rei_catalogo_selecao_saldo.sql');
    await db.exec('set role service_role');
    const gestao = await rpc('gestaoSnapshot');
    assert.deepEqual(Object.fromEntries(gestao.produtos.map(p=>[p.id,p.quantidadeDisponivel])),
      { hamburguer:2, pipoca:0, prato:null, suco:2 });
    const mantida = await rpc('setSelection',{revisao:gestao.revisao, ids:['pipoca','suco']});
    assert.deepEqual(mantida.ids,['pipoca','suco']);
    const retirada = await rpc('setSelection',{revisao:mantida.revisao, ids:['suco']});
    assert.equal((await rpc('setSelection',{revisao:retirada.revisao,ids:['pipoca','suco']})).code,'ESTOQUE_ALTERADO');
    assert.deepEqual((await rpc('selection')).ids,['suco']);
  });

  await t.test('sincronização 10 → 0 → 15 preserva seleção e desconta reserva do suco', async () => {
    const {lerCatalogo}=await import('../supabase/functions/rei-catalogo-pedidos/catalogo.ts');
    const loja=structuredClone(dadosLoja);
    const item=loja.porLoja.l1.produtos.find(p=>p.id==='pipoca');
    item.nome='Biscoito teste';
    item.categoria='Biscoito / Salgadinho';
    await rpc('setActive',{ativo:true});
    for (const saldo of [10,0,15]) {
      item.estoque=saldo;
      await db.query("update public.estado set dados=$1, atualizado_em=clock_timestamp() where id='atual'",[JSON.stringify(loja)]);
      if (saldo===10) {
        const {revisao}=await rpc('selection');
        await rpc('setSelection',{ids:['suco','pipoca'],revisao});
      }
      const painel=await rpc('gestaoSnapshot');
      assert.deepEqual(painel.ids,['pipoca','suco']);
      assert.equal(painel.produtos.find(p=>p.id==='pipoca').quantidadeDisponivel,saldo);
      const vitrine=lerCatalogo((await rpc('snapshot')).dados,'https://example.supabase.co');
      assert.deepEqual(Object.fromEntries(vitrine.produtos.map(({publico:p})=>[p.id,p.quantidadeDisponivel])),
        saldo ? {pipoca:saldo,suco:2} : {suco:2});
    }
  });
});
