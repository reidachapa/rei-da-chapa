const assert = require('node:assert/strict');
const { test } = require('node:test');
const precos = require('../purchase-pricing.js');

test('juros percentuais usam o líquido após descontos de item e de nota', () => {
  const itens = [{ qtd: 1, valor: 50, desconto: 10 }, { qtd: 2, valor: 30 }];
  assert.deepEqual(precos.calcularJurosNota(itens, 10, 5, 'percent'), { total: 4.5, porItem: [1.8, 2.7] });
});

test('rateio em reais distribui cada centavo entre produto, ingrediente, pão, despesa e patrimônio', () => {
  const tipos = ['prod', 'ing', 'pao', 'despesa', 'patrimonio'];
  const itens = tipos.map(tipoItem => ({ tipoItem, qtd: 1, valor: 10 }));
  const resultado = precos.calcularJurosNota(itens, 0, 5.03, 'valor');
  assert.equal(resultado.total, 5.03);
  assert.deepEqual(resultado.porItem, [1.01, 1, 1.01, 1, 1.01]);
  const anotados = itens.map((it, i) => ({ ...it, jurosRateado: resultado.porItem[i] }));
  const separado = precos.separarValoresDaCompra({ itens: anotados, juros: 5.03, valor: 55.03 });
  assert.equal(separado.estoqueCentavos, 3302);
  assert.equal(separado.despesas[0].valorCentavos, 1100);
  assert.equal(separado.patrimonio[0].valorCentavos, 1101);
});

test('o custo previsto e a margem do item usam os juros rateados', () => {
  const itens = [{ tipoItem: 'prod', nome: 'Suco', qtd: 2, valor: 10, lucroPct: 50, modoPreco: 'percentual' }];
  const r = precos.calcular({ itens, jurosNota: 10, jurosNotaTipo: 'percentual' });
  assert.equal(r.porIndice[0].custoMedio, 15);
  assert.equal(r.porIndice[0].preco, 22.5);
  const percentual = precos.calcular({ itens, jurosNota: 10, jurosNotaTipo: 'percent' });
  assert.equal(percentual.porIndice[0].custoMedio, 11);
  assert.equal(percentual.porIndice[0].preco, 16.5);
});
