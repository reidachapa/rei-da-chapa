const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

function vencimentos() {
  const modulo = path.join(__dirname, '../purchase-payables.js');
  assert.ok(fs.existsSync(modulo), 'as regras de vencimento devem existir');
  return require(modulo);
}

test('o atalho conta 30 dias corridos a partir da compra', () => {
  const { somarDias } = vencimentos();
  assert.equal(somarDias('2026-11-19', 30), '2026-12-19');
  assert.equal(somarDias('2024-01-30', 30), '2024-02-29');
  assert.equal(somarDias('2026-12-20', 30), '2027-01-19');
  assert.equal(somarDias('2026-02-30', 30), '');
});

test('pendências de qualquer mês aparecem em ordem de vencimento, com as sem data no fim', () => {
  const { listarPendentes } = vencimentos();
  const notas = [
    { id: 'sem-data', tipoRegistro: 'compra', data: '2026-08-01', status: 'pendente' },
    { id: 'longe', tipoRegistro: 'compra', data: '2026-11-10', status: 'pendente', vencimento: '2027-01-07' },
    { id: 'paga', tipoRegistro: 'compra', status: 'pago', vencimento: '2026-11-19' },
    { id: 'proxima', tipoRegistro: 'compra', data: '2026-10-26', status: 'pendente', vencimento: '2026-11-26' },
    { id: 'vencida', tipoRegistro: 'compra', data: '2026-09-10', status: 'pendente', vencimento: '2026-11-18' },
    { id: 'hoje', tipoRegistro: 'compra', status: 'pendente', vencimento: '2026-11-19' },
    { id: 'despesa', tipoRegistro: 'despesa', status: 'pendente', vencimento: '2026-11-19' },
  ];
  assert.deepEqual(listarPendentes(notas, '2026-11-19').map(item => [item.nota.id, item.situacao, item.dias]), [
    ['vencida', 'vencido', -1], ['hoje', 'hoje', 0], ['proxima', 'proximo', 7],
    ['longe', 'futuro', 49], ['sem-data', 'semData', null],
  ]);
});

function carregarAvisoContas(notas) {
  const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
  const inicio = html.indexOf('  // ===== 1) AVISO FLUTUANTE DE CONTAS =====');
  const fim = html.indexOf('  // ===== 2) LINHA "TOTAL DESCONTO POR ITEM"', inicio);
  assert(inicio >= 0 && fim > inicio);
  const texto = { textContent: '' };
  const elementos = new Map([['avisoContasTexto', texto]]);
  const destinos = [];
  const abas = [];
  const window = { VencimentosCompras: vencimentos(), abrirModalDespesa: nota => destinos.push(nota.id) };
  const document = {
    createElement: () => ({ style: {} }),
    getElementById: id => elementos.get(id),
    body: { appendChild: elemento => elementos.set(elemento.id, elemento) },
    querySelector: seletor => ({ click: () => abas.push(seletor) }),
  };
  new Function('window', 'document', 'despesas', 'lojaAtivaId', 'souGerente', 'moeda',
    'ehDespesaAvulsa', 'abrirModalDespesaAvulsa', 'setTimeout', html.slice(inicio, fim))(
    window, document, notas, 'l1', () => true, valor => valor.toFixed(2),
    nota => nota.tipoRegistro === 'despesa', id => destinos.push(id), fn => fn()
  );
  window.atualizarAvisoContas();
  return { aviso: elementos.get('avisoContas'), texto, destinos, abas, renderizar: window.atualizarAvisoContas };
}

test('o aviso abre a nota anunciada, some durante o uso e volta ao reabrir se ainda está pendente', () => {
  const notas = [
    { id: 'futura', fornecedor: 'Outra nota', status: 'pendente', vencimento: '2026-12-10', valor: 40 },
    { id: 'vencida', fornecedor: 'Fornecedor A', status: 'pendente', vencimento: '2026-11-27', valor: 1188.87 },
  ];
  const tela = carregarAvisoContas(notas);
  assert.match(tela.texto.textContent, /Fornecedor A/);
  assert.match(tela.texto.textContent, /\+1 conta/);
  tela.aviso.onclick();
  assert.deepEqual(tela.destinos, ['vencida']);
  assert.deepEqual(tela.abas, ['.tab[data-tab="compras"]']);
  assert.equal(tela.aviso.style.display, 'none');
  tela.renderizar();
  assert.equal(tela.aviso.style.display, 'none');
  assert.match(carregarAvisoContas(notas).texto.textContent, /Fornecedor A/);
  notas[1].status = 'pago';
  assert.match(carregarAvisoContas(notas).texto.textContent, /Outra nota/);
});

test('o X fecha o aviso sem abrir conta e as pendências continuam disponíveis na próxima abertura', () => {
  const notas = [{ id: 'vencida', fornecedor: 'Fornecedor A', status: 'pendente', valor: 80 }];
  const tela = carregarAvisoContas(notas);
  assert.match(tela.aviso.innerHTML, /id="btnFecharAvisoContas"/);
  tela.aviso.onclick({ target: { closest: seletor => seletor === '#btnFecharAvisoContas' ? {} : null } });
  tela.renderizar();
  assert.equal(tela.aviso.style.display, 'none');
  assert.deepEqual(tela.destinos, []);
  assert.deepEqual(tela.abas, []);
  assert.equal(carregarAvisoContas(notas).aviso.style.display, 'flex');
  notas[0].status = 'pago';
  assert.equal(carregarAvisoContas(notas).aviso.style.display, 'none');
});

test('quando a conta anunciada é uma despesa avulsa, o aviso abre a sua própria tela', () => {
  const tela = carregarAvisoContas([{ id: 'energia', descricao: 'Energia', status: 'pendente', tipoRegistro: 'despesa', valor: 80 }]);
  tela.aviso.onclick();
  assert.deepEqual(tela.destinos, ['energia']);
  assert.deepEqual(tela.abas, ['.tab[data-tab="despesas"]']);
  assert.equal(tela.aviso.style.display, 'none');
});
