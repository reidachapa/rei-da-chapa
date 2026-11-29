const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const DatasPedido = require('../order-dates.js');
const { calcular } = require('../monthly-cash.js');
const { valorDevido } = require('../order-adjustments.js');
const EstoqueIngredientes = require('../ingredient-stock.js');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
function trecho(inicio, fim) {
  const a = html.indexOf(inicio);
  const b = html.indexOf(fim, a);
  assert(a >= 0 && b > a, inicio);
  return html.slice(a, b);
}

function tela({ historico = [], produtos = [], paes = [], ingredientes = [], salvar } = {}) {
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
        value: '', checked: false, disabled: false, textContent: '', innerHTML: '',
        classList: { add: nome => classes.add(nome), remove: nome => classes.delete(nome), contains: nome => classes.has(nome) },
        querySelectorAll: () => [],
        addEventListener(tipo, fn) { this[tipo] = fn; },
      });
    }
    return nos.get(seletor);
  }
  const janela = { DatasPedido, __authPermitido: true, renderVmItens() {} };
  const editar = trecho('let editandoHistId = null;', "$('#btnEditarDet').addEventListener");
  const abrirManual = trecho('const vendasManuaisPendentes', 'async function gravarVendaManualComBaixa')
    + trecho('function preencherCatalogoVendaManual', 'window.salvarVendaManual = async function()');
  const salvarManual = trecho('window.salvarVendaManual = async function()', '\n(function(){');
  const executar = new Function('deps', [
    'const {$, janela:window, filtros, historico, produtos, paes, ingredientes, salvar, avisos, EstoqueIngredientes} = deps;',
    'const document={getElementById:id=>$("#"+id)}, $$=()=>filtros, lojaAtivaId="teste", clientes=[];',
    'let histFiltro="hoje";',
    'const periodoHist=f=>f==="hoje"?{ini:new Date("2026-11-29"),fim:new Date("2026-11-30")}:{ini:new Date(0),fim:new Date("2100-01-01")};',
    'const acharPedidoHist=id=>historico.find(p=>p.id===id), pagamentosDoPedido=p=>Object.entries(p.pagamentos||{});',
    'const souGerente=()=>true, clienteDoPedido=()=>null, uid=()=>"venda-historica-abcdef";',
    'const toast=texto=>avisos.push(texto), renderHistorico=()=>{}, renderClientes=()=>{}, renderDRE=()=>{}, renderStats=()=>{};',
    'const arredondarCentavos=v=>Math.round(v*100)/100;',
    'const compararTextoCadastro=(a,b)=>a.localeCompare(b,"pt-BR"), esc=String;',
    'const clonarDadosEstado=structuredClone, dadosIguais=(a,b)=>JSON.stringify(a)===JSON.stringify(b);',
    'const reservadoIng=()=>0,reservadoPao=()=>0,reservadoProprio=()=>0;',
    'const ehRefeicao=p=>p.tipoCadastro==="refeicao",usaLoteRefeicao=p=>ehRefeicao(p)&&p.rendimentoLote>0;',
    'const consumirSaldoIngrediente=(ing,qtd)=>Object.assign(ing,EstoqueIngredientes.consumir(ing,qtd));',
    editar, abrirManual, salvarManual,
    `async function gravarVendaManualComBaixa(loja,venda) {
      const snapshot={porLoja:{[loja]:structuredClone({historico,produtos,paes,ingredientes})}};
      try{projetarVendaManualComBaixa(snapshot,{loja,venda})}catch(error){return {ok:false,error}}
      const resultado=await salvar();
      if(resultado.ok){
        const confirmado=snapshot.porLoja[loja];
        historico.splice(0,historico.length,...confirmado.historico);
        for(const [origem,fim] of [[produtos,confirmado.produtos],[paes,confirmado.paes],[ingredientes,confirmado.ingredientes]]){
          origem.forEach((item,i)=>Object.assign(item,fim[i]));
        }
      }
      return resultado;
    }`,
    'return {abrirModalEditarHist,filtro:()=>histFiltro};',
  ].join('\n'));
  return { $, historico, avisos, janela, app: executar({ $, janela, filtros, historico, produtos, paes, ingredientes, salvar, avisos, EstoqueIngredientes }) };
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

test('selecionar produtos do catálogo preenche a venda antiga e permite corrigir o preço da época', async () => {
  const produtos = [
    { id: 'refri', nome: 'Refrigerante 2 L', preco: 13, custo: 8, estoque: 0 },
    { id: 'agua', nome: 'Água 500 ml', preco: 4, custo: 2, estoque: 7 },
  ];
  const h = tela({ produtos, salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  const seletor = h.$('#vmProdutoCatalogo');
  assert.match(seletor.innerHTML, /Água 500 ml[\s\S]*Refrigerante 2 L/);
  seletor.value = 'refri';
  h.janela.adicionarProdutoVendaManual();
  assert.equal(seletor.value, '');
  assert.deepEqual(h.janela.vendaItensTemp[0], { produtoId: 'refri', nome: 'Refrigerante 2 L', qtd: 1, valor: 13, custo: 8 });
  seletor.value = 'agua';
  h.janela.adicionarProdutoVendaManual();
  Object.assign(h.janela.vendaItensTemp[0], { qtd: 2, valor: 12 });
  h.$('#vmData').value = '2025-10-31';
  await h.janela.salvarVendaManual();
  assert.equal(h.historico[0].total, 28);
  assert.deepEqual(h.historico[0].itens.map(it => it.nome), ['Refrigerante 2 L', 'Água 500 ml']);
  assert.deepEqual(produtos.map(p => p.estoque), [0, 7]);
});

test('a baixa é opcional e soma as quantidades pelo produto do catálogo ao tentar salvar novamente', async () => {
  const produto = { id: 'coca', nome: 'Coca-Cola', estoque: 10, preco: 7, custo: 4 };
  let tentativas = 0;
  const h = tela({ produtos: [produto], salvar: async () => ({ ok: ++tentativas > 1 }) });
  h.janela.abrirVendaManual();
  assert.ok(html.includes('id="vmBaixarEstoque"'));
  const baixa = h.$('#vmBaixarEstoque');
  assert.equal(baixa.checked, false);
  baixa.checked = true;
  h.$('#vmProdutoCatalogo').value = 'coca';
  h.janela.adicionarProdutoVendaManual();
  h.$('#vmProdutoCatalogo').value = 'coca';
  h.janela.adicionarProdutoVendaManual();
  h.janela.vendaItensTemp[0].qtd = 2;
  await h.janela.salvarVendaManual();
  assert.equal(produto.estoque, 10);
  assert.equal(h.historico.length, 0);
  await h.janela.salvarVendaManual();
  assert.equal(h.historico.length, 1);
  assert.equal(produto.estoque, 7);
  assert.equal(tentativas, 2);
  h.janela.abrirVendaManual();
  assert.equal(baixa.checked, false);
});

test('baixa de lanche usa o pão e ingredientes do cadastro e baixa só porções da refeição em lote', async () => {
  const paes = [{ id: 'brioche', nome: 'Brioche', estoque: 8 }];
  const ingredientes = [{ id: 'carne', nome: 'Carne', estoque: 20 }];
  const produtos = [
    { id: 'x', nome: 'Hambúrguer', estoque: 0, preco: 12, pao: 'brioche', ingredientes: { carne: 2 } },
    { id: 'r', tipoCadastro: 'refeicao', nome: 'Refeição', estoque: 4, preco: 15, rendimentoLote: 4, ingredientes: { carne: 6 } },
  ];
  const h = tela({ produtos, paes, ingredientes, salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  h.$('#vmBaixarEstoque').checked = true;
  for(const produto of produtos){
    h.$('#vmProdutoCatalogo').value = produto.id;
    h.janela.adicionarProdutoVendaManual();
  }
  await h.janela.salvarVendaManual();
  assert.equal(h.historico[0].total, 27);
  assert.equal(paes[0].estoque, 7);
  assert.equal(ingredientes[0].estoque, 18);
  assert.equal(produtos[1].estoque, 3);
});

test('venda antiga com baixa marcada pede correção antes de salvar quantidade maior que o saldo', async () => {
  const produto = { id: 'coca', nome: 'Coca-Cola', estoque: 2, preco: 7, custo: 4 };
  const h = tela({ produtos: [produto], salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  h.$('#vmBaixarEstoque').checked = true;
  h.$('#vmProdutoCatalogo').value = 'coca';
  h.janela.adicionarProdutoVendaManual();
  h.janela.vendaItensTemp[0].qtd = 3;
  await h.janela.salvarVendaManual();
  assert.equal(h.historico.length, 0);
  assert.equal(produto.estoque, 2);
  assert.match(h.avisos.at(-1), /estoque.*Coca-Cola/i);
  h.$('#vmBaixarEstoque').checked = false;
  await h.janela.salvarVendaManual();
  assert.equal(h.historico.length, 1);
  assert.equal(produto.estoque, 2);
});
