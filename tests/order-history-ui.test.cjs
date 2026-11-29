const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const DatasPedido = require('../order-dates.js');
const { calcular } = require('../monthly-cash.js');
const { valorDevido } = require('../order-adjustments.js');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
function trecho(inicio, fim) {
  const a = html.indexOf(inicio);
  const b = html.indexOf(fim, a);
  assert(a >= 0 && b > a, inicio);
  return html.slice(a, b);
}

function tela({ historico = [], salvar } = {}) {
  const nos = new Map();
  const avisos = [];
  const filtros = [
    { dataset: { filtro: 'hoje' }, classList: { toggle() {} } },
    { dataset: { filtro: 'todos' }, classList: { toggle() {} } },
  ];
  function $(seletor) {
    if (!nos.has(seletor)) {
      const classes = new Set();
      nos.set(seletor, {
        value: '', disabled: false, textContent: '',
        classList: { add: nome => classes.add(nome), remove: nome => classes.delete(nome), contains: nome => classes.has(nome) },
        querySelectorAll: () => [],
        addEventListener(tipo, fn) { this[tipo] = fn; },
      });
    }
    return nos.get(seletor);
  }
  const janela = { DatasPedido, __authPermitido: true, renderVmItens() {} };
  const editar = trecho('let editandoHistId = null;', "$('#btnEditarDet').addEventListener");
  const abrirManual = trecho('const vendasManuaisPendentes', 'window.adicionarItemVendaManual');
  const salvarManual = trecho('window.salvarVendaManual = async function()', '\n(function(){');
  const executar = new Function('deps', [
    'const {$, janela:window, filtros, historico, salvar, avisos} = deps;',
    'const document={getElementById:id=>$("#"+id)}, $$=()=>filtros, lojaAtivaId="teste", clientes=[];',
    'let histFiltro="hoje";',
    'const periodoHist=f=>f==="hoje"?{ini:new Date("2026-11-29"),fim:new Date("2026-11-30")}:{ini:new Date(0),fim:new Date("2100-01-01")};',
    'const acharPedidoHist=id=>historico.find(p=>p.id===id), pagamentosDoPedido=p=>Object.entries(p.pagamentos||{});',
    'const souGerente=()=>true, clienteDoPedido=()=>null, uid=()=>"venda-historica-abcdef";',
    'const toast=texto=>avisos.push(texto), renderHistorico=()=>{}, renderClientes=()=>{}, renderDRE=()=>{}, renderStats=()=>{};',
    'const arredondarCentavos=v=>Math.round(v*100)/100;',
    editar, abrirManual, salvarManual,
    'return {abrirModalEditarHist,filtro:()=>histFiltro};',
  ].join('\n'));
  return { $, historico, avisos, janela, app: executar({ $, janela, filtros, historico, salvar, avisos }) };
}

test('editar data e observação mantém os pagamentos divididos e a quitação registrada', async () => {
  const pedido = {
    id: 'pedido-antigo', cliente: 'Cliente', total: 40, taxaEntrega: 5, pago: true, pagamento: 'misto',
    pagamentos: { pix: 22, dinheiro: 18 }, pagoEm: '2025-11-14T20:00:00Z',
    data: '2025-11-02T02:30:00Z', finalizadoEm: '2025-11-02T02:50:00Z',
    itens: [{ nome: 'Pedido já lançado', qtd: 1 }],
  };
  let enviado;
  const h = tela({ historico: [pedido], salvar: async () => { enviado = structuredClone(pedido); return { ok: true }; } });
  h.app.abrirModalEditarHist(pedido.id);
  assert.equal(h.$('#editHistData').value, '2025-11-01');
  h.$('#editHistData').value = '2025-10-31';
  h.$('#editHistObs').value = 'Conferido com o comprovante';
  await h.$('#btnSalvarEditHist').click();
  assert.equal(enviado.data, '2025-11-01T02:30:00.000Z');
  assert.equal(enviado.finalizadoEm, '2025-11-01T02:50:00.000Z');
  assert.deepEqual(enviado.pagamentos, { pix: 22, dinheiro: 18 });
  assert.equal(enviado.pagoEm, '2025-11-14T20:00:00Z');
  assert.equal(enviado.pagamento, 'misto');
  assert.equal(enviado.obs, 'Conferido com o comprovante');
  assert.equal(h.app.filtro(), 'todos');
});

test('venda antiga vai para o Caixa no dia de Brasília e a tentativa repetida conserva o ID', async () => {
  let tentativas = 0;
  let resolver;
  const h = tela({ salvar: () => { tentativas++; return new Promise(resolve => { resolver = resolve; }); } });
  h.janela.abrirVendaManual();
  h.$('#vmData').value = '2025-10-31';
  h.$('#vmHora').value = '23:45';
  h.janela.vendaItensTemp.push({ nome: 'Produto', qtd: 2, valor: 15, custo: 6 });
  const primeira = h.janela.salvarVendaManual();
  await h.janela.salvarVendaManual();
  assert.equal(tentativas, 1);
  assert(h.$('#btnSalvarVendaManual').disabled);
  resolver({ ok: false });
  await primeira;
  const pedido = h.historico[0];
  assert.equal(pedido.data, '2025-11-01T02:45:00.000Z');
  const nova = h.janela.salvarVendaManual();
  assert.equal(h.historico.length, 1);
  assert.equal(h.historico[0].id, pedido.id);
  resolver({ ok: true });
  await nova;
  assert.equal(tentativas, 2);
  assert.equal(calcular({ historico: h.historico, despesas: [] }, '2025-10', valorDevido).recebido, 3000);
  assert.equal(calcular({ historico: h.historico, despesas: [] }, '2025-11', valorDevido).recebido, 0);
});
