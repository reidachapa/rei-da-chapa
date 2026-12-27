const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { pathToFileURL } = require('node:url');
const { test } = require('node:test');

const modules = () => import('../supabase/functions/rei-catalogo-pedidos/catalogo.ts');
const origin = 'https://example.supabase.co';
const foto = `${origin}/storage/v1/object/public/rei-catalogo-fotos/${'a'.repeat(64)}.jpg`;
const estado = {
  porLoja: {
    l1: {
      produtos: [
        { id: 'burger', nome: 'Hambúrguer da casa', categoria: 'Hambúrguer', preco: 12.34,
          pao: 'brioche', ingredientes: { bacon: 1 }, imagem: foto, custo: 5 },
        { id: 'refri', nome: 'Refrigerante', categoria: 'Refrigerante', preco: 5.5,
          estoque: 3, imagem: 'https://example.org/track.jpg' },
        { id: 'Patrimonio', nome: 'Balcão', categoria: 'Patrimônio', preco: 1, estoque: 10 },
        { id: 'ing_interno', nome: 'Insumo', categoria: 'Hambúrguer', isIng: true, preco: 1, estoque: 10 },
        { id: 'gelo', nome: 'Gelo', categoria: 'Gelo', preco: 1, estoque: 10 },
      ],
      ingredientes: [
        { id: 'bacon', nome: 'Bacon', categoria: 'carne', precoExtra: 1.23, estoque: 4 },
        { id: 'embalagem', nome: 'Embalagem', categoria: 'outro', precoExtra: 1, estoque: 10 },
      ],
      paes: [{ id: 'brioche', estoque: 3 }],
      clientes: [{ telefone: 'privado' }],
    },
    l2: { produtos: [{ id: 'outra_loja', nome: 'Outra loja' }] },
  },
  categoriasPDVOcultas: ['Gelo'],
};

test('vitrine publica somente as vendas e adicionais elegíveis da loja principal', async () => {
  const { lerCatalogo } = await modules();
  const catalogo = lerCatalogo(estado, origin).produtos.map((registro) => registro.publico);
  assert.deepEqual(catalogo, [
    { id: 'burger', nome: 'Hambúrguer da casa', categoria: 'Hambúrguer', descricao: '', preco: 1234, quantidadeDisponivel: 3,
      imagem: foto, receita: [{id:'bacon', nome:'Bacon', quantidade:1}], adicionais: [{ id: 'ing_bacon', nome: 'Bacon', preco: 123, quantidadeDisponivel: 2 }] },
    { id: 'refri', nome: 'Refrigerante', categoria: 'Refrigerante', descricao: '', preco: 550, quantidadeDisponivel: 3, adicionais: [] },
    { id: 'gelo', nome: 'Gelo', categoria: 'Gelo', descricao: '', preco: 100, quantidadeDisponivel: 10, adicionais: [] },
  ]);
});

test('disponibilidade usa a receita-base sem expor saldos de insumos', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const copia = structuredClone(estado);
  const loja = copia.porLoja.l1;
  loja.produtos[0].ingredientes = { bacon: 1, tomate: 0.1 };
  loja.paes[0].estoque = 5;
  loja.ingredientes.push({ id: 'tomate', nome: 'Tomate', estoque: 0.3, categoria: 'salada' });
  loja.produtos.push(
    { id: 'almoco', nome: 'Almoço', categoria: 'Refeição', tipoCadastro: 'refeicao', preco: 15, estoque: 0 },
    { id: 'jantar', nome: 'Jantar', categoria: 'Refeição', tipoCadastro: 'refeicao', rendimentoLote: 5, preco: 15, estoque: 2 },
  );
  const catalogo = lerCatalogo(copia, origin);
  assert.deepEqual(catalogo.produtos.map(({ publico }) => [publico.id, publico.quantidadeDisponivel]), [
    ['burger', 3], ['refri', 3], ['gelo', 10], ['almoco', null], ['jantar', 2],
  ]);
  const pedido = (quantidade) => lerItens([{ produtoId: 'burger', quantidade, adicionais: [] }]);
  assert.equal(cotar(catalogo, pedido(3), 3702).total, 3702);
  assert.throws(() => cotar(catalogo, pedido(4), 4936), { code: 'ESTOQUE_ALTERADO' });
});

test('total usa centavos do catálogo e exige consentimento se o preço mudou', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const catalogo = lerCatalogo(estado, origin);
  const itens = lerItens([{ produtoId: 'burger', quantidade: 2, adicionais: ['ing_bacon'] }]);
  const pedido = cotar(catalogo, itens, 2714);
  assert.equal(pedido.total, 2714);
  assert.equal(pedido.itens[0].preco, 1234);
  assert.deepEqual(pedido.itens[0].adicionais, [{ id: 'ing_bacon', nome: 'Bacon', preco: 123 }]);
  assert.throws(() => cotar(catalogo, itens, 2713), { code: 'CATALOGO_ALTERADO', status: 409 });
});

test('quantidade do adicional considera o pão e o ingrediente usado na receita-base', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const copia = structuredClone(estado);
  const loja = copia.porLoja.l1;
  loja.ingredientes.push(
    { id: 'queijo', nome: 'Queijo', categoria: 'queijo', precoExtra: 2, estoque: 9 },
    { id: 'molho', nome: 'Molho da casa', categoria: 'molho', precoExtra: 0.5, semEstoque: true },
    { id: 'ovo', nome: 'Ovo', categoria: 'outro', precoExtra: 1, estoque: 0 },
  );
  const catalogo = lerCatalogo(copia, origin);
  const opcoes = catalogo.produtos[0].publico.adicionais;
  assert.deepEqual(opcoes.map(({ id, quantidadeDisponivel }) => [id, quantidadeDisponivel]), [
    ['ing_bacon', 2], ['ing_queijo', 3], ['ing_molho', 3],
  ]);
  assert.throws(() => cotar(catalogo, lerItens([
    { produtoId: 'burger', quantidade: 3, adicionais: ['ing_bacon'] },
  ]), 4071), { code: 'ESTOQUE_ALTERADO' });

  loja.produtos[0].ingredientes.bacon = 0.1;
  loja.ingredientes[0].estoque = 3.3;
  const fracionario = lerCatalogo(copia, origin);
  assert.equal(fracionario.produtos[0].publico.adicionais[0].quantidadeDisponivel, 3);
  assert.equal(cotar(fracionario, lerItens([
    { produtoId: 'burger', quantidade: 3, adicionais: ['ing_bacon'] },
  ]), 4071).total, 4071);
});

test('estoque é agregado entre linhas com diferentes adicionais', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const catalogo = lerCatalogo(estado, origin);
  const itens = lerItens([
    { produtoId: 'burger', quantidade: 2, adicionais: ['ing_bacon'] },
    { produtoId: 'burger', quantidade: 1, adicionais: [] },
  ]);
  assert.throws(() => cotar(catalogo, itens, 3948), { code: 'ESTOQUE_ALTERADO', status: 409 });
});

test('rejeita adicionais repetidos, estoque esgotado e identificadores fora da vitrine', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const catalogo = lerCatalogo(estado, origin);
  assert.throws(() => lerItens([{ produtoId: 'burger', quantidade: 1, adicionais: ['ing_bacon', 'ing_bacon'] }]), { status: 400 });
  const preparo = (produtoId, quantidade, adicionais = []) => lerItens([{ produtoId, quantidade, adicionais }]);
  for (const itens of [preparo('burger', 4), preparo('burger', 1, ['ing_embalagem']), preparo('Patrimonio', 1)]) {
    assert.throws(() => cotar(catalogo, itens, 1234), { code: 'ESTOQUE_ALTERADO', status: 409 });
  }
});

const pglite = process.env.REI_PGLITE_MODULE;
test('migração e fila privada de pedidos no PostgreSQL local', { skip: !pglite }, async (t) => {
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
  const versao = '2026-12-03T00:00:00.000Z';
  await db.query('INSERT INTO public.estado VALUES ($1, $2::jsonb, $3)', ['atual', JSON.stringify(estado), versao]);
  const migration = require('node:path').resolve(__dirname, '../supabase/migrations/20261203163250_rei_catalogo_pedidos.sql');
  await db.exec(await readFile(migration, 'utf8'));
  const rpc = async (acao, dados = {}) => (
    await db.query('SELECT public.rei_catalogo_fila($1, $2::jsonb) AS resposta', [acao, JSON.stringify(dados)])
  ).rows[0].resposta;
  const itens = [{ produtoId: 'burger', nome: 'Hambúrguer da casa', quantidade: 1, preco: 1234, adicionais: [] }];
  const dados = (id = randomUUID(), origem = 'b'.repeat(64)) => (
    { id, assinatura: 'a'.repeat(64), itens, versao, total: 1234, fonte: origem }
  );

  await t.test('bloqueia acesso anon e authenticated a tabelas e chamadas protegidas', async () => {
    for (const role of ['anon', 'authenticated']) {
      await db.exec('SET ROLE ' + role);
      await assert.rejects(rpc('list'), { code: '42501' });
      await assert.rejects(rpc('snapshot'), { code: '42501' });
      await assert.rejects(rpc('settings'), { code: '42501' });
      await assert.rejects(rpc('setActive', { ativo: true }), { code: '42501' });
      await assert.rejects(db.query('SELECT * FROM app_internal.rei_catalogo_pedidos'), { code: '42501' });
    }
    await db.exec('SET ROLE service_role');
  });

  await t.test('começa pausado e o banco recusa pedido novo mesmo se o PDV não mudou', async () => {
    assert.deepEqual(await rpc('settings'), { ativo: false });
    const pausa = { status: 503, code: 'CATALOGO_PAUSADO', message: 'O cardápio está temporariamente pausado.' };
    assert.deepEqual(await rpc('snapshot'), pausa);
    assert.deepEqual(await rpc('create', dados()), pausa);
    assert.deepEqual(await rpc('setActive', { ativo: true }), { ativo: true });
    const anterior = dados(randomUUID(), 'f'.repeat(64));
    const recibo = await rpc('create', anterior);
    assert.equal(recibo.id, anterior.id);
    assert.deepEqual(await rpc('setActive', { ativo: false }), { ativo: false });
    assert.deepEqual(await rpc('create', dados()), pausa);
    assert.deepEqual(await rpc('replay', anterior), recibo);
    assert.deepEqual(await rpc('create', anterior), recibo);
    assert((await rpc('list')).some(pedido => pedido.id === anterior.id));
    assert.deepEqual(await rpc('setActive', { ativo: true }), { ativo: true });
  });

  await t.test('snapshot só inclui inventário selecionado da loja principal', async () => {
    const snapshot = await rpc('snapshot');
    assert.equal(new Date(snapshot.versao).toISOString(), versao);
    assert.deepEqual(Object.keys(snapshot.dados.porLoja), ['l1']);
    assert.deepEqual(Object.keys(snapshot.dados.porLoja.l1).sort(), ['ingredientes', 'paes', 'produtos']);
  });

  await t.test('versão de preço desatualizada falha e UUID só cria uma pendência', async () => {
    const entrada = dados();
    assert.equal((await rpc('create', { ...entrada, versao: '2026-12-02T00:00:00Z' })).code, 'CATALOGO_DESATUALIZADO');
    assert.equal(await rpc('replay', entrada), null);
    const [primeiro, repetido] = await Promise.all([rpc('create', entrada), rpc('create', entrada)]);
    assert.equal(primeiro.id, entrada.id);
    assert.equal(primeiro.status, 'pendente');
    assert.equal(primeiro.total, 1234);
    assert.deepEqual(repetido, primeiro);
    assert.deepEqual(await rpc('replay', entrada), primeiro);
    assert.equal((await rpc('create', { ...entrada, assinatura: 'c'.repeat(64) })).code, 'REQUISICAO_CONFLITANTE');
    assert.equal((await rpc('list')).filter((pedido) => pedido.id === entrada.id).length, 1);
  });

  await t.test('disputa de atendimento tem um vencedor, com confirmação idempotente', async () => {
    const { id } = await rpc('create', dados());
    const [um, dois] = [randomUUID(), randomUUID()];
    const resultados = await Promise.all([rpc('claim', { id, claimToken: um }), rpc('claim', { id, claimToken: dois })]);
    const vencedor = resultados.find((pedido) => pedido.status === 'em_atendimento');
    assert.ok(vencedor);
    assert.equal(resultados.filter((pedido) => pedido.code === 'PEDIDO_EM_ATENDIMENTO').length, 1);
    const claimToken = vencedor.claimToken;
    const outroToken = claimToken === um ? dois : um;
    assert.equal((await rpc('claim', { id, claimToken })).claimToken, claimToken);
    assert.equal((await rpc('release', { id, claimToken: outroToken })).status, 409);
    assert.equal((await rpc('complete', { id, claimToken })).code, 'PDV_NAO_CONFIRMADO');
    const listado = (await rpc('list')).find((pedido) => pedido.id === id);
    assert.equal(listado.status, 'em_atendimento');
    assert.equal(listado.claimToken, undefined);
    await db.query(`
      UPDATE public.estado SET dados = jsonb_set(dados, '{porLoja,l1,pedidos}', $1::jsonb)
      WHERE id = 'atual'
    `, [JSON.stringify([{ id }])]);
    assert.deepEqual(await rpc('complete', { id, claimToken }), { ok: true });
    assert.deepEqual(await rpc('complete', { id, claimToken }), { ok: true });
    assert.equal((await rpc('claim', { id, claimToken })).code, 'JA_REGISTRADO');
    assert.equal((await rpc('list')).some((pedido) => pedido.id === id), false);
  });

  await t.test('expiração retoma pedido e venda já sincronizada fecha a pendência', async () => {
    const { id } = await rpc('create', dados());
    const antigo = randomUUID();
    assert.equal((await rpc('claim', { id, claimToken: antigo })).status, 'em_atendimento');
    await db.query(`
      UPDATE app_internal.rei_catalogo_pedidos SET expira_em = now() - interval '1 second' WHERE id = $1
    `, [id]);
    assert.equal((await rpc('list')).find((pedido) => pedido.id === id).status, 'pendente');
    const claimToken = randomUUID();
    assert.equal((await rpc('claim', { id, claimToken })).claimToken, claimToken);
    assert.equal((await rpc('complete', { id, claimToken: antigo })).status, 409);
    assert.deepEqual(await rpc('release', { id, claimToken }), { ok: true });
    assert.deepEqual(await rpc('release', { id, claimToken }), { ok: true });
    await db.query(`
      UPDATE public.estado SET dados = jsonb_set(dados, '{porLoja,l1,historico}', $1::jsonb)
      WHERE id = 'atual'
    `, [JSON.stringify([{ id }])]);
    assert.equal((await rpc('claim', { id, claimToken: randomUUID() })).code, 'JA_REGISTRADO');
    assert.equal((await rpc('list')).some((pedido) => pedido.id === id), false);
  });

  await t.test('trava excesso de pedidos de uma origem e preserva replay', async () => {
    const origem = 'd'.repeat(64);
    let entrada;
    for (let i = 0; i < 6; i++) {
      entrada = dados(randomUUID(), origem);
      assert.equal((await rpc('create', entrada)).id, entrada.id);
    }
    assert.equal((await rpc('create', dados(randomUUID(), origem))).status, 429);
    assert.equal((await rpc('create', entrada)).id, entrada.id);
    const outra = dados(randomUUID(), 'e'.repeat(64));
    assert.equal((await rpc('create', outra)).id, outra.id);
  });

  await t.test('a Edge cria e acompanha o mesmo pedido na fila até o PDV gravar', async () => {
    const { criarManipulador } = await import('../supabase/functions/rei-catalogo-pedidos/index.ts');
    const chaveLoja = 'sessao.atendente.assinatura';
    const chaveGerente = 'sessao.gerente.assinatura';
    await db.exec('RESET ROLE');
    const selecaoPath = require('node:path').resolve(__dirname, '../supabase/migrations/20261204071304_rei_catalogo_selecao.sql');
    await db.exec(await readFile(selecaoPath, 'utf8'));
    await db.exec("create function public.rei_pdv_sessao() returns jsonb language sql as $$select '{}'::jsonb$$");
    for (const nome of ['20261205192527_rei_catalogo_aviso','20261206001000_rei_catalogo_horarios','20261206114000_rei_catalogo_atendimento']) {
      await db.exec(await readFile(require('node:path').join(require('node:path').dirname(selecaoPath),nome+'.sql'),'utf8'));
    }
    await db.exec("update public.rei_catalogo_aviso set inicio=to_char((now() at time zone 'America/Sao_Paulo')-interval '1 hour','HH24:MI'), fim=to_char((now() at time zone 'America/Sao_Paulo')+interval '1 hour','HH24:MI')");
    await db.exec('SET ROLE service_role');
    const { revisao } = await rpc('selection');
    assert.deepEqual((await rpc('setSelection', { ids: ['burger'], revisao })).ids, ['burger']);
    const urlPublica = 'https://reidachapa.github.io/rei-da-chapa/cardapio/';
    const responder = criarManipulador({
      url: origin, servico: 'teste', publica: 'publica', urlPublica, origens: [], permitirLocal: false,
      rede: async (url, options) => {
        if (url.endsWith('/rei_pdv_sessao')) {
          assert.equal(options.headers.apikey, 'publica');
          const perfil = options.headers.Authorization === `Bearer ${chaveGerente}` ? 'gerente' : 'atendente';
          return Response.json({ verificado: true, perfil });
        }
        const { p_acao, p_dados } = JSON.parse(options.body);
        return Response.json(await rpc(p_acao, p_dados));
      },
    });
    const chamar = (action, dados = {}, chave = '') => responder(new Request(origin, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: chave ? `Bearer ${chave}` : '' },
      body: JSON.stringify({ action, ...dados }),
    }));
    const id = randomUUID();
    const envio = { requestId: id, totalEsperado: 2714,
      itens: [{ produtoId: 'burger', quantidade: 2, adicionais: ['ing_bacon'] }] };
    const criar = await chamar('create', envio);
    assert.equal(criar.status, 200);
    const { pedido } = await criar.json();
    assert.equal(pedido.id, id);
    assert.equal(pedido.status, 'pendente');
    assert.equal(pedido.total, 2714);
    assert.deepEqual(await (await chamar('setActive', { ativo: false }, chaveGerente)).json(), { ativo: false, url: urlPublica });
    const vitrine = await (await chamar('catalog')).json();
    assert.equal(vitrine.atendimento.estado,'pausado');
    assert.deepEqual(vitrine.produtos.map(item=>item.id),['burger']);
    const novo = await chamar('create', { ...envio, requestId: randomUUID() });
    assert.equal(novo.status, 409);
    assert.deepEqual(await novo.json(), { code:'CATALOGO_PAUSADO', message:'Pedidos temporariamente pausados. Volte mais tarde.' });
    assert.deepEqual(await (await chamar('create', envio)).json(), { pedido });
    assert.equal((await chamar('list')).status, 401);
    const { pedidos } = await (await chamar('list', {}, chaveLoja)).json();
    assert.equal(pedidos.find(item => item.id === id).referencia, pedido.referencia);
    const claimToken = randomUUID();
    const atender = await chamar('claim', { id, claimToken }, chaveLoja);
    assert.equal((await atender.json()).pedido.claimToken, claimToken);
    const antesDaVenda = await chamar('complete', { id, claimToken }, chaveLoja);
    assert.equal((await antesDaVenda.json()).code, 'PDV_NAO_CONFIRMADO');
    await db.query("UPDATE public.estado SET dados = jsonb_set(dados, '{porLoja,l1,pedidos}', $1::jsonb) WHERE id = 'atual'",
      [JSON.stringify([{ id }])]);
    assert.deepEqual(await (await chamar('complete', { id, claimToken }, chaveLoja)).json(), { ok: true });
    const restante = await (await chamar('list', {}, chaveLoja)).json();
    assert(!restante.pedidos.some(item => item.id === id));
    assert.deepEqual(await (await chamar('setActive', { ativo: true }, chaveGerente)).json(), { ativo: true, url: urlPublica });
    const catalogo = await chamar('catalog');
    assert.equal(catalogo.status, 200);
    assert.deepEqual((await catalogo.json()).produtos.map(item => item.id), ['burger']);
  });
});

test('venda direta só para unidades simples e mantém o saldo que limita a cotação', async () => {
  const { lerCatalogo, cotar } = await modules();
  const dados = structuredClone(estado);
  const { produtos } = dados.porLoja.l1;
  produtos.push({ id: 'lata', nome: '473ml Antarctica', categoria: 'Produtos',
    unidade: 'un', preco: 5, estoque: 10 });
  produtos[0].unidade = 'un';
  const catalogo = lerCatalogo(dados, origin);
  const lata = catalogo.produtos.find(p => p.publico.id === 'lata').publico;
  assert.equal(lata.vendaDireta, true);
  assert.equal(lata.quantidadeDisponivel, 10);
  assert.equal(catalogo.produtos.find(p => p.publico.id === 'burger').publico.vendaDireta, undefined);
  assert.deepEqual(cotar(catalogo,[{produtoId:'lata', quantidade:10, adicionais:[]}], 5000).consumo, {'prod:lata':10});
  assert.throws(() => cotar(catalogo,[{produtoId:'lata', quantidade:11, adicionais:[]}], 5500), {code:'ESTOQUE_ALTERADO'});
});

test('montagens diferentes preservam o preço base, cobram dois extras e disputam o mesmo pão', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const copia = structuredClone(estado);
  const loja = copia.porLoja.l1;
  loja.produtos[0].vegetariano = true;
  loja.produtos[0].ingredientes.alface = 1;
  loja.ingredientes.push({id:'alface',nome:'Alface',categoria:'Salada',estoque:4});
  loja.paes[0].estoque = 1;
  const catalogo = lerCatalogo(copia, origin);
  assert.equal(catalogo.produtos[0].publico.vegetariano,true);
  assert.ok(!catalogo.produtos[0].publico.adicionais.some(a=>a.id==='ing_alface'));
  const normal = {produtoId:'burger', quantidade:1, adicionais:[], reducoes:{}};
  const editado = {...normal, adicionais:['ing_bacon','ing_bacon'], reducoes:{alface:1}};
  const pedido = cotar(catalogo,lerItens([editado]),1480);
  assert.deepEqual(pedido.consumo,{'pao:brioche':1,'ing:bacon':3});
  assert.deepEqual(pedido.itens[0].montagem.reducoes,[{id:'alface',nome:'Alface',quantidade:1}]);
  assert.equal(lerItens([normal,editado]).length,2);
  assert.throws(()=>cotar(catalogo,lerItens([normal,editado]),2714),{code:'ESTOQUE_ALTERADO'});
  assert.throws(()=>cotar(catalogo,lerItens([{...normal,adicionais:['ing_alface']}]),1234),{code:'ESTOQUE_ALTERADO'});
  assert.equal(cotar(catalogo,lerItens([{...normal,reducoes:{alface:1}}]),1234).total,1234);
});

test('fardos de 6, 8 ou 12 usam o preço vigente e consomem unidades do mesmo SKU', async () => {
  const { lerCatalogo, lerItens, cotar } = await modules();
  const copia = structuredClone(estado);
  const produto = copia.porLoja.l1.produtos.find(p => p.id === 'refri');
  produto.estoque = 72;
  for (const fardo of [6,8,12]) {
    produto.unidadesPorFardo = fardo;
    const catalogo = lerCatalogo(copia,origin);
    const item = {produtoId:'refri',quantidade:1,adicionais:[]};
    const cotado = cotar(catalogo,lerItens([item,{...item,fardo}]),550*(fardo+1));
    assert.deepEqual(cotado.consumo,{'prod:refri':fardo+1});
    assert.equal(cotado.itens.find(p=>p.fardo).preco,550*fardo);
  }
});

test('seleção pública independe de categorias ocultas do PDV e mantém o saldo da receita', async () => {
  const { lerCatalogo, cotar, lerItens } = await modules();
  const dados = structuredClone(estado);
  dados.categoriasPDVOcultas = ['Hambúrguer', 'Gelo', 'Novidades da loja'];
  // O snapshot SQL já contém somente itens escolhidos pelo gerente.
  dados.porLoja.l1.produtos = [dados.porLoja.l1.produtos[0],
    { id: 'novo', nome: 'Chaveiro', categoria: 'Novidades da loja', preco: 3.5, estoque: 2 },
    { id: 'sem_preco', nome: 'Box', categoria: 'Produtos', preco: 0, estoque: 10 },
    { id: 'restrito', nome: 'Medicamento', categoria: 'Novidades da loja', preco: 5, estoque: 3 },
  ];
  const c = lerCatalogo(dados, origin);
  assert.deepEqual(c.produtos.map(p => p.publico.id), ['burger', 'novo']);
  assert.equal(c.produtos[0].publico.quantidadeDisponivel, 3);
  assert.equal(cotar(c, lerItens([{ produtoId: 'burger', quantidade: 1, adicionais:[], reducoes:{} }]),1234).total,1234);
  assert.throws(() => cotar(c, lerItens([{ produtoId: 'gelo', quantidade: 1, adicionais:[] }]),100), {code:'ESTOQUE_ALTERADO'});
});
