const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const VencimentosCompras = require('../purchase-payables.js');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
function trecho(inicio, fim) {
  const a = html.indexOf(inicio);
  const b = html.indexOf(fim, a);
  assert(a >= 0 && b > a);
  return html.slice(a, b);
}

function telaDeDespesas(despesas = []) {
  const campos = new Map();
  function getElementById(id) {
    if (!campos.has(id)) campos.set(id, {
      value: '', innerHTML: '', options: [{ value: 'luz' }],
      classList: { add() {}, remove() {} },
    });
    return campos.get(id);
  }
  const avisos = [];
  const caixa = { diaBrasil: () => '2026-12-02' };
  const contexto = {
    despesas, document: { getElementById },
    $: seletor => getElementById(seletor.slice(1)),
    window: { CaixaMensal: caixa, VencimentosCompras },
    despesaAvulsaEditandoId: null, despesasAvulsasMes: '', despesaAvulsaItensTemp: [],
    DESPESA_LABEL: { luz: { e: '💡', txt: 'Luz' }, outro: { e: '💸', txt: 'Despesa' } },
    souGerente: () => true, toast: mensagem => avisos.push(mensagem),
    ehDespesaAvulsa: d => d.tipoRegistro === 'despesa', despesasVinculadasDeCompra: () => [],
    popularCategoriasDespesaAvulsa() {}, instalarCampoCategoriaFinanceira() {},
    atualizarCampoCategoriaFinanceira() {}, atualizarCamposAbastecimento() {},
    renderItensDespesaAvulsa() {}, renderDRE() {}, salvar() {}, uid: () => 'teste',
    dataHojeLocal: () => '2026-12-02', categoriaLabelSelecionada: () => 'Luz',
    categoriaEhAbastecimentoDespesa: () => false, interpretarNumeroFinanceiroBR: () => null,
    validarItensDespesaAvulsa: () => true, itemDespesaAvulsaTemConteudo: () => false,
    calcularTotalDespesaAvulsa: () => 42.5, rotuloCategoriaFinanceira: () => 'Luz',
    formatarDetalhesFinanceirosDespesa: () => '', rotuloMes: () => 'Dez/2026',
    esc: String, moeda: valor => String(valor),
  };
  vm.runInNewContext(
    trecho('function atualizarCamposPagamentoDespesaAvulsa()', '\nfunction itemDespesaAvulsaTemConteudo(') +
    trecho('function salvarDespesaAvulsa(', "\ndocument.getElementById('btnNovaDespesaPagina')"),
    contexto,
  );
  return {
    abrir: id => contexto.abrirModalDespesaAvulsa(id),
    salvar: () => contexto.salvarDespesaAvulsa({ preventDefault() {} }),
    renderizar: () => contexto.renderDespesasAvulsas(),
    campo: getElementById, avisos,
  };
}

test('o formulário preserva o vencimento ao registrar uma despesa já vencida e ao marcar como paga', () => {
  const despesas = [];
  const tela = telaDeDespesas(despesas);
  tela.abrir(null);
  assert.equal(tela.campo('despAvulsaVencimento').value, '');
  tela.campo('despAvulsaDescricao').value = 'Conta de luz';
  tela.campo('despAvulsaStatus').value = 'pendente';
  tela.campo('despAvulsaVencimento').value = '2026-11-27';
  tela.salvar();
  assert.equal(despesas[0].vencimento, '2026-11-27');
  assert.match(tela.campo('listaDespesasAvulsas').innerHTML, /compra-prazo-vencido[^>]*>Vencido em 27\/11\/2026/);

  tela.abrir(despesas[0].id);
  assert.equal(tela.campo('despAvulsaVencimento').value, '2026-11-27');
  tela.campo('despAvulsaStatus').value = 'pago';
  tela.salvar();
  assert.equal(despesas[0].vencimento, '2026-11-27');
  assert.equal(despesas[0].status, 'pago');
  assert.doesNotMatch(tela.campo('listaDespesasAvulsas').innerHTML, /Vencido/);
});

test('o vencimento é opcional e uma data impossível é rejeitada', () => {
  assert.match(trecho('<div id="modalDespesaAvulsa"', '<div id="modalPersonalizar"'), /<input id="despAvulsaVencimento" type="date">/);
  const despesas = [];
  const tela = telaDeDespesas(despesas);
  tela.abrir(null);
  tela.campo('despAvulsaDescricao').value = 'Aluguel';
  tela.campo('despAvulsaVencimento').value = '2026-11-31';
  tela.salvar();
  assert.equal(despesas.length, 0);
  assert.match(tela.avisos[0], /vencimento/i);
  tela.campo('despAvulsaVencimento').value = '';
  tela.salvar();
  assert.equal(despesas.length, 1);
  assert.equal(despesas[0].vencimento, null);
});
