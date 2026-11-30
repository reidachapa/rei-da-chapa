const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function ranking() {
  const modulo = path.join(__dirname, '../purchase-supplier-rank.js');
  assert.ok(fs.existsSync(modulo), 'o cálculo do ranking de compras deve existir');
  return require(modulo);
}

test('soma as notas pagas e pendentes pelo total líquido e agrupa variações do fornecedor', () => {
  const { calcular } = ranking();
  const notas = Object.freeze([
    { tipoRegistro: 'compra', fornecedor: ' Ação do Sul ', status: 'pago', valor: 800.10, desconto: 30 },
    { fornecedor: 'ACAO  do    Sul', status: 'pendente', valor: '24,35' },
    { fornecedor: 'Panificadora Leste', status: 'pago', valor: '700.00' },
    { fornecedor: '  ', valor: 74.50 },
    { tipoRegistro: 'despesa', fornecedor: ' Ação do Sul ', valor: 100_000 },
    null,
  ]);

  assert.deepEqual(calcular(notas), {
    quantidadeNotas: 4,
    totalCentavos: 159895,
    fornecedores: [
      { nome: 'Ação do Sul', quantidadeNotas: 2, totalCentavos: 82445 },
      { nome: 'Panificadora Leste', quantidadeNotas: 1, totalCentavos: 70000 },
      { nome: 'Sem fornecedor', quantidadeNotas: 1, totalCentavos: 7450 },
    ],
  });
});

test('resolve empates de valor pela quantidade de notas e pelo nome em português', () => {
  const { calcular } = ranking();
  const resultado = calcular([
    { fornecedor: 'Zeta', valor: 20 },
    { fornecedor: 'Ábaco', valor: 20 },
    { fornecedor: 'Distribuidora', valor: 13.2 },
    { fornecedor: 'Distribuidora', valor: 6.8 },
  ]);
  assert.deepEqual(resultado.fornecedores.map(fornecedor => fornecedor.nome), ['Distribuidora', 'Ábaco', 'Zeta']);
});

test('arredonda cada nota para centavos antes de somar e conta compras de valor zero', () => {
  const { calcular } = ranking();
  const resultado = calcular([
    { fornecedor: 'Mercado', valor: 1.005 },
    { fornecedor: 'Mercado', valor: 10.075 },
    { fornecedor: 'Mercado', valor: '1.000,01' },
    { fornecedor: 'Mercado', valor: 0 },
  ]);
  assert.equal(resultado.quantidadeNotas, 4);
  assert.equal(resultado.totalCentavos, 101110);
  assert.deepEqual(calcular([]), { quantidadeNotas: 0, totalCentavos: 0, fornecedores: [] });
});
