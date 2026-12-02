const assert = require('node:assert/strict');
const test = require('node:test');
const NumerosHistorico = require('../order-history-numbering.js');

test('prevê identificadores distintos para pedidos legados e venda antiga', () => {
  const loja = {
    contadores: { geral: 5, diario: 5 },
    historico: [
      { id: 'manual', numero: 'M5v7m15', data: '2026-11-28' },
      { id: 'segundo', numero: 5, finalizadoEm: '2026-10-26T23:29:00Z' },
      { id: 'primeiro', numero: 5, finalizadoEm: '2026-10-26T23:01:00Z' },
    ],
    pedidos: [{ id: 'aberto', numero: 5 }],
  };
  const original = structuredClone(loja);
  assert.deepEqual(NumerosHistorico.prever(loja), {
    numeros: new Map([['primeiro', 1], ['segundo', 2], ['manual', 3]]),
    ultimo: 3,
  });
  assert.deepEqual(loja, original);
  assert.equal(NumerosHistorico.aplicar(loja), true);
  assert.deepEqual(loja.historico, original.historico.map((pedido, i) => ({ ...pedido, numeroHistorico: 3 - i })));
  assert.deepEqual(loja.pedidos, original.pedidos);
  assert.deepEqual(loja.contadores, { geral: 5, diario: 5, historico: 3 });
  assert.equal(NumerosHistorico.aplicar(loja), false);
});

test('preserva a referência na edição da data e segue a sequência depois de excluir e lançar uma venda retroativa', () => {
  const loja = {
    historico: [
      { id: 'a', data: '2026-10-27', numeroHistorico: 1 },
      { id: 'b', data: '2026-10-28', numeroHistorico: 2 },
    ],
    contadores: { historico: 2 },
  };

  loja.historico[0].data = '2026-11-11';
  loja.historico.pop();
  loja.historico.push({ id: 'retroativa', data: '2026-10-17' });
  assert.equal(NumerosHistorico.aplicar(loja), true);
  assert.deepEqual(loja.historico.map(pedido => pedido.numeroHistorico), [1, 3]);
  assert.equal(loja.contadores.historico, 3);
});

test('desempata de modo consistente e corrige uma referência persistida em duplicidade', () => {
  const historico = [
    { id: 'z', data: '2026-10-01', numeroHistorico: 7 },
    { id: 'a', data: '2026-10-01', numeroHistorico: 7 },
    { id: 3, data: '2026-10-01' },
    { data: '2026-09-01' },
  ];
  const loja = { contadores: { historico: 10 }, historico };
  assert.deepEqual(NumerosHistorico.prever(loja), NumerosHistorico.prever({ ...loja, historico: [...historico].reverse() }));
  NumerosHistorico.aplicar(loja);
  assert.deepEqual(loja.historico.map(pedido => pedido.numeroHistorico), [12, 7, 11, undefined]);
  assert.equal(loja.contadores.historico, 12);
});

test('um histórico vazio conserva a última numeração de vendas excluídas', () => {
  const loja = { historico: [], contadores: { historico: 4 } };
  assert.deepEqual(NumerosHistorico.prever(loja), { numeros: new Map(), ultimo: 4 });
  assert.equal(NumerosHistorico.aplicar(loja), false);
  assert.equal(NumerosHistorico.aplicar({}), false);
});

test('o número exibido acompanha as vendas restantes após excluir e receber novos registros', () => {
  const loja = {
    contadores: { historico: 10 },
    historico: [
      { id: 'nova', numeroHistorico: 10, data: '2026-12-02' },
      { id: 'primeira', numeroHistorico: 8, data: '2026-12-02' },
      { id: 'segunda', numeroHistorico: 9, data: '2026-12-02' },
    ],
    pedidos: [{ id: 'em-andamento', numero: 11 }],
  };
  assert.deepEqual(NumerosHistorico.numerosExibidos(loja), new Map([['primeira', 1], ['segunda', 2], ['nova', 3]]));
  loja.historico.pop();
  loja.historico.push({ id: 'retroativa', data: '2026-10-02' });
  const estado = structuredClone(loja);
  assert.deepEqual(NumerosHistorico.numerosExibidos(loja), new Map([['primeira', 1], ['nova', 2], ['retroativa', 3]]));
  assert.deepEqual(loja, estado);
});
