const assert = require('node:assert/strict');
const test = require('node:test');
const Historico = require('../historico-vendas-sync.js');

function estado(revisao, lojas = {}) {
  return { id: 'atual', atualizado_em: '2026-12-04T15:00:00Z',
    rei_historico_revisao: revisao, dados: { porLoja: lojas } };
}
function venda(loja, id, total = 10) {
  return { loja_id: loja, pedido_id: id, dados: { id, total, itens: [{ id: 'p1', qtd: 1 }] } };
}
function conectar(estados, paginas) {
  const escopos = [], consultas = [];
  const supa = {
    from(tabela) {
      escopos.push(tabela);
      return { select(campos) {
        assert.equal(campos, '*');
        return { eq(campo, valor) {
          assert.deepEqual([campo, valor], ['id', 'atual']);
          return { async maybeSingle() {
            assert.ok(estados.length, 'consulta inesperada ao estado');
            return { data: estados.shift(), error: null };
          } };
        } };
      } };
    },
    async rpc(nome, parametros) {
      assert.equal(nome, 'rei_vendas_historico_pagina');
      consultas.push(parametros);
      assert.ok(paginas.length, 'página inesperada');
      return paginas.shift();
    },
  };
  return { supa, escopos, consultas };
}
const pagina = data => ({ data, error: null });
const historico = (resultado, loja = 'l1') => resultado.data.dados.porLoja[loja].historico;

test('estado legado preserva histórico em linha e descarta o cache normalizado', async () => {
  const linha = estado(null, { l1: { historico: [{ id: 'a', total: 10 }] } });
  const { supa, consultas } = conectar([linha], []);
  const resultado = await Historico.lerEstado(supa, { revisao: 3, porLoja: {} });
  assert.deepEqual(resultado, { data: linha, error: null, cache: null });
  assert.equal(consultas.length, 0);
});

test('leitura completa consulta por cursor e não reaproveita objetos mutáveis na tela', async () => {
  const lote = Array.from({ length: 200 }, (_, i) => venda('l1', 'v' + String(i).padStart(3, '0')));
  const fim = venda('l2', 'z');
  const lojas = { l1: { historico: [], produtos: [] }, l2: { historico: [], produtos: [] } };
  const { supa, consultas } = conectar([estado(5, lojas), estado(5, lojas)], [pagina(lote), pagina([fim])]);
  const resultado = await Historico.lerEstado(supa);
  assert.equal(resultado.error, null);
  assert.equal(historico(resultado).length, 200);
  assert.equal(historico(resultado, 'l2')[0].id, 'z');
  assert.deepEqual(consultas, [
    { p_revisao: 5, p_depois: 0, p_loja_cursor: null, p_pedido_cursor: null, p_limite: 200 },
    { p_revisao: 5, p_depois: 0, p_loja_cursor: 'l1', p_pedido_cursor: 'v199', p_limite: 200 },
  ]);
  assert.ok(Object.isFrozen(resultado.cache));
  assert.ok(Object.isFrozen(resultado.cache.porLoja.l1.v000.itens));
  historico(resultado)[0].itens[0].qtd = 99;
  lote[0].dados.itens[0].qtd = 77;
  const igual = await Historico.lerEstado(supa, resultado.cache);
  assert.equal(historico(igual)[0].itens[0].qtd, 1);
  assert.equal(consultas.length, 2);
});

test('leitura incremental reconcilia inclusão, alteração e tombstone sem modificar cache anterior', async () => {
  const lojas = { l1: { historico: [] }, l2: { historico: [] } };
  const inicial = conectar([estado(8, lojas)], [pagina([venda('l1', 'a'), venda('l1', 'b')])]);
  const primeira = await Historico.lerEstado(inicial.supa);
  const mudancas = conectar([estado(9, lojas)], [
    pagina([{ loja_id: 'l1', pedido_id: 'a', dados: null }, venda('l1', 'b', 20), venda('l2', 'b', 30)]),
  ]);
  const atual = await Historico.lerEstado(mudancas.supa, primeira.cache);
  assert.equal(atual.error, null);
  assert.deepEqual(historico(atual).map(v => [v.id, v.total]), [['b', 20]]);
  assert.deepEqual(historico(atual, 'l2').map(v => [v.id, v.total]), [['b', 30]]);
  assert.equal(mudancas.consultas[0].p_depois, 8);
  assert.equal(primeira.cache.porLoja.l1.b.total, 10);
  assert.ok(primeira.cache.porLoja.l1.a);
});

test('confirmação da revisão seguinte atualiza vendas e aplica tombstones sem mudar cache anterior', async () => {
  const lojas = { l1: { historico: [] }, l2: { historico: [] } };
  const inicial = conectar([estado(8, lojas)], [
    pagina([venda('l1', 'a'), venda('l1', 'b'), venda('l2', 'z')]),
  ]);
  const { cache } = await Historico.lerEstado(inicial.supa);
  const alteracoes = [venda('l1', 'a', 90), { loja_id: 'l1', pedido_id: 'b', dados: null }];
  const confirmado = Historico.confirmarGravacao(cache, '9', alteracoes);
  assert.equal(confirmado.revisao, 9);
  assert.equal(confirmado.porLoja.l1.a.total, 90);
  assert.equal(confirmado.porLoja.l1.b, undefined);
  assert.equal(cache.porLoja.l1.a.total, 10);
  assert.ok(cache.porLoja.l1.b);
  assert.equal(confirmado.porLoja.l2, cache.porLoja.l2);
  assert.ok(Object.isFrozen(confirmado.porLoja.l1.a.itens));
  alteracoes[0].dados.itens[0].qtd = 99;
  assert.equal(confirmado.porLoja.l1.a.itens[0].qtd, 1);

  const prox = conectar([estado(9, lojas)], []);
  const leitura = await Historico.lerEstado(prox.supa, confirmado);
  assert.deepEqual(historico(leitura).map(v => [v.id, v.total]), [['a', 90]]);
  assert.equal(prox.consultas.length, 0);
});

test('revisão igual, incompatível ou alteração incompleta conserva cache confirmado', async () => {
  const lojas = { l1: { historico: [] } };
  const inicial = conectar([estado(8, lojas)], [pagina([venda('l1', 'a')])]);
  const { cache } = await Historico.lerEstado(inicial.supa);
  const novas = [venda('l1', 'a', 90)];
  assert.equal(Historico.confirmarGravacao(null, 9, novas), null);
  for (const revisao of [7, 8, 10, null, undefined]) {
    assert.equal(Historico.confirmarGravacao(cache, revisao, novas), cache);
  }
  assert.equal(Historico.confirmarGravacao(cache, 9, []), cache);
  assert.equal(Historico.confirmarGravacao(cache, 9, [novas[0], { loja_id: 'l1', pedido_id: 'b' }]), cache);
});

test('40001 descarta todas as páginas parciais e relê a revisão a partir do cache confirmado', async () => {
  const lojas = { l1: { historico: [] } };
  const inicial = conectar([estado(8, lojas)], [pagina([venda('l1', 'original')])]);
  const primeira = await Historico.lerEstado(inicial.supa);
  const lote = Array.from({ length: 200 }, (_, i) => venda('l1', 'parcial' + String(i).padStart(3, '0')));
  const mudancas = conectar([estado(9, lojas), estado(10, lojas)], [
    pagina(lote), { data: null, error: { code: '40001' } }, pagina([venda('l1', 'ada')]),
  ]);
  const atual = await Historico.lerEstado(mudancas.supa, primeira.cache);
  assert.equal(atual.error, null);
  assert.deepEqual(historico(atual).map(v => v.id).sort(), ['ada', 'original']);
  assert.deepEqual(mudancas.consultas.map(x => [x.p_revisao, x.p_depois]), [[9, 8], [9, 8], [10, 8]]);
  assert.deepEqual(Object.keys(primeira.cache.porLoja.l1), ['original']);
});

test('falha nas páginas ou IDs repetidos nunca devolvem estado com histórico incompleto', async () => {
  const lojas = { l1: { historico: [] } };
  const inicial = conectar([estado(1, lojas)], [pagina([venda('l1', 'a')])]);
  const anterior = (await Historico.lerEstado(inicial.supa)).cache;
  const paginaQuebrada = { code: '42501', message: 'Sem acesso' };
  const falha = conectar([estado(2, lojas)], [{ data: null, error: paginaQuebrada }]);
  assert.deepEqual(await Historico.lerEstado(falha.supa, anterior),
    { data: null, error: paginaQuebrada, cache: anterior });
  const duplicada = conectar([estado(2, lojas)], [pagina([venda('l1', 'a'), venda('l1', 'a')])]);
  const resultado = await Historico.lerEstado(duplicada.supa, anterior);
  assert.equal(resultado.data, null);
  assert.equal(resultado.cache, anterior);
  assert.match(resultado.error.message, /duplicad/);
});

test('gravação projeta somente vendas alteradas e mantém os dados originais separados', () => {
  const base = { porLoja: { l1: { historico: [{ id: 'a', total: 10 }, { id: 'b', total: 20 }] },
    l2: { historico: [{ id: 'a', total: 30 }] } } };
  const gravados = { porLoja: { l1: { historico: [{ id: 'a', total: 15 }, { id: 'c', total: 25 }],
    estoque: { itens: [100] } }, l2: { historico: [{ total: 30, id: 'a' }] } } };
  const { dados, alteracoes } = Historico.prepararGravacao(base, gravados);
  assert.deepEqual(dados, { porLoja: { l1: { historico: [], estoque: { itens: [100] } }, l2: { historico: [] } } });
  assert.deepEqual(alteracoes.slice().sort((a, b) => a.pedido_id.localeCompare(b.pedido_id)), [
    { loja_id: 'l1', pedido_id: 'a', dados: { id: 'a', total: 15 } },
    { loja_id: 'l1', pedido_id: 'b', dados: null },
    { loja_id: 'l1', pedido_id: 'c', dados: { id: 'c', total: 25 } },
  ]);
  alteracoes[0].dados.total = 90;
  dados.porLoja.l1.estoque.itens[0] = 999;
  assert.equal(gravados.porLoja.l1.historico[0].total, 15);
  assert.equal(gravados.porLoja.l1.estoque.itens[0], 100);
  assert.equal(base.porLoja.l1.historico.length, 2);
});

test('não projeta uma gravação ambígua quando o ID falta ou se repete', () => {
  const com = historico => ({ porLoja: { l1: { historico } } });
  assert.throws(() => Historico.prepararGravacao(com([]), com([{ total: 10 }])), /identific/);
  assert.throws(() => Historico.prepararGravacao(com([{ id: 'a' }, { id: 'a' }]), com([])), /duplicad/);
  assert.throws(() => Historico.prepararGravacao(com([]), com([{ id: 'a' }, { id: 'a' }])), /duplicad/);
});
