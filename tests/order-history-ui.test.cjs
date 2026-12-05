const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const DatasPedido = require('../order-dates.js');
const { calcular } = require('../monthly-cash.js');
const AjustesPedido = require('../order-adjustments.js');
const { valorDevido } = AjustesPedido;
const EstoqueIngredientes = require('../ingredient-stock.js');
const NumerosHistorico = require('../order-history-numbering.js');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
function trecho(inicio, fim) {
  const a = html.indexOf(inicio);
  const b = html.indexOf(fim, a);
  assert(a >= 0 && b > a, inicio);
  return html.slice(a, b);
}

function tela({ historico = [], produtos = [], paes = [], ingredientes = [], clientes = [], salvar } = {}) {
  const nos = new Map();
  const avisos = [];
  const filtros = [
    { dataset: { filtro: 'hoje' }, classList: { toggle() {} } },
    { dataset: { filtro: 'todos' }, classList: { toggle() {} } },
  ];
  function $(seletor) {
    if (!nos.has(seletor)) {
      const classes = new Set();
      const atributos = new Map();
      nos.set(seletor, {
        id: seletor.replace(/^#/, ''), value: '', checked: false, disabled: false, hidden: false, textContent: '', innerHTML: '',
        classList: { add: nome => classes.add(nome), remove: nome => classes.delete(nome), contains: nome => classes.has(nome) },
        querySelectorAll: () => [],
        setAttribute: (nome, valor) => atributos.set(nome, valor),
        getAttribute: nome => atributos.get(nome),
        removeAttribute: nome => atributos.delete(nome),
        scrollIntoView() {},
        addEventListener(tipo, fn) { this[tipo] = fn; },
      });
    }
    return nos.get(seletor);
  }
  const janela = { DatasPedido, EstoqueIngredientes, AjustesPedido, __authPermitido: true };
  const editar = trecho('let editandoHistId = null;', "$('#btnEditarDet').addEventListener");
  const inicioRenderManual = html.lastIndexOf('window.renderVmItens = function()');
  const abrirManual = html.slice(inicioRenderManual, html.indexOf('async function gravarVendaManualComBaixa', inicioRenderManual))
    + trecho("let produtoVmSelecionado='';", 'window.salvarVendaManual = async function()');
  const salvarManual = trecho('window.salvarVendaManual = async function()', '\n(function(){');
  const executar = new Function('deps', [
    'const {$, janela:window, filtros, historico, produtos, paes, ingredientes, clientes, salvar, avisos, EstoqueIngredientes} = deps;',
    'const document={getElementById:id=>$("#"+id)}, $$=()=>filtros, lojaAtivaId="teste";',
    'let histFiltro="hoje", histBusca="", histPagina=0; const HIST_VENDAS_POR_PAGINA=50, contadores={};',
    'const numeroPedidoExibicao=p=>p.numeroDia;',
    trecho('function periodoHist(', "var comprasFiltro='hoje';"),
    trecho('function paginarHistorico(', "document.getElementById('buscaCompras').addEventListener"),
    'const acharPedidoHist=id=>historico.find(p=>p.id===id), pagamentosDoPedido=p=>Object.entries(p.pagamentos||{});',
    'const souGerente=()=>true, clienteDoPedido=()=>null, uid=()=>"venda-historica-abcdef";',
    'const toast=texto=>avisos.push(texto), renderHistorico=()=>{}, renderClientes=()=>{}, renderDRE=()=>{}, renderStats=()=>{};',
    'const arredondarCentavos=v=>Math.round(v*100)/100;',
    trecho('function normalizarNomeCadastro', 'function chaveOrdenacaoCategoriaCadastro'),
    trecho('function lerMoeda(', 'function lerDescontoNota('),
    'const esc=String;',
    'const moeda=valor=>valor.toLocaleString("pt-BR",{style:"currency",currency:"BRL"});',
    'const formatarQtdEstoque=(qtd,unidade)=>qtd.toLocaleString("pt-BR",{maximumFractionDigits:3})+" "+(unidade||"un.");',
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
    'return {abrirModalEditarHist,filtro:()=>histFiltro,mostrarSugestoesVendaManual,buscarProdutosVendaManual,selecionarProdutoCatalogoVendaManual,navegarCatalogoVendaManual,buscarClientesVendaManual,selecionarClienteVendaManual};',
  ].join('\n'));
  return { $, historico, avisos, janela, app: executar({ $, janela, filtros, historico, produtos, paes, ingredientes, clientes, salvar, avisos, EstoqueIngredientes }) };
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
  assert.equal(h.app.filtro(), '2025-10');
});

test('o filtro mantém a posição na sequência do Histórico e a busca com # usa o número exibido', () => {
  const historico = [
    { id: 'antiga', numero: 1, numeroDia: 1, numeroHistorico: 8, data: '2026-12-01T23:00:00Z' },
    { id: 'segunda', numero: 3, numeroDia: 1, numeroHistorico: 9, data: '2026-12-02T03:36:00Z' },
    { id: 'terceira', numero: 2, numeroDia: 2, numeroHistorico: 10, data: '2026-12-02T03:37:00Z' },
  ];
  const consultar = new Function('window', 'historico', `
    const contadores={historico:10}, numeroPedidoExibicao=p=>p.numeroDia;
    let histFiltro, histBusca;
    const periodoHist=filtro=>({ini:new Date(filtro==='hoje'?'2026-12-02':'2026-01-01'),fim:new Date('2027-01-01')});
    ${trecho('function numerosPedidosHistorico()', "var comprasFiltro='hoje';")}
    return (filtro, busca) => {
      histFiltro=filtro;
      histBusca=busca;
      return pedidosFiltradosHist().map(p=>[p.id,numeroPedidoNoHistorico(p)]);
    };
  `)({ NumerosHistorico }, historico);
  assert.deepEqual(consultar('hoje', ''), [['terceira', 3], ['segunda', 2]]);
  assert.deepEqual(consultar('todos', '#2'), [['segunda', 2]]);
  historico[1].pago = true;
  assert.deepEqual(consultar('todos', '#2'), [['segunda', 2]]);
  historico.splice(1, 1);
  assert.deepEqual(consultar('todos', '#2'), [['terceira', 2]]);
});

test('a lista prevê a baixa agregada e atualiza com alterações de quantidade, sem mexer no estoque', () => {
  const produto = { id: 'coca', nome: 'Coca-Cola', estoque: 10, preco: 7, custo: 4 };
  const h = tela({ produtos: [produto] });
  h.janela.abrirVendaManual();
  const previa = h.$('#vmPreviaEstoque');
  assert.equal(previa.hidden, true);
  h.$('#vmBaixarEstoque').checked = true;
  for (let i = 0; i < 2; i++) {
    h.app.selecionarProdutoCatalogoVendaManual('coca');
    h.janela.adicionarProdutoVendaManual();
  }
  h.janela.atualizarVmQtd(0, '2');
  assert.equal(previa.hidden, false);
  assert.equal((previa.innerHTML.match(/Coca-Cola/g) || []).length, 1);
  assert.match(previa.innerHTML, /Atual[\s\S]*10 un\.[\s\S]*Saída[\s\S]*3 un\.[\s\S]*Vai ficar[\s\S]*7 un\./);
  h.janela.atualizarVmQtd(0, '12');
  assert.match(previa.innerHTML, /Estoque insuficiente/);
  assert.doesNotMatch(previa.innerHTML, /Vai ficar/);
  assert.equal(produto.estoque, 10);
  h.$('#vmBaixarEstoque').checked = false;
  h.janela.renderVmPreviaEstoque();
  assert.equal(previa.hidden, true);
});

test('a previsão mostra a baixa estimada na unidade do ingrediente do lanche', () => {
  const paes = [{ id: 'p', nome: 'Brioche', estoque: 6 }];
  const ingredientes = [
    { id: 's', nome: 'Molho', unidadeEstoque: 'g', estoqueEstimado: 650, consumoMedia: true, fatorConsumoMedia: 50, semEstoque: true },
    { id: 'a', nome: 'Alface', unidadeEstoque: 'g', estoqueEstimado: null, semEstoque: true },
  ];
  const produtos = [{ id: 'h', nome: 'Hambúrguer', pao: 'p', ingredientes: { s: 1, a: 1 } }];
  const h = tela({ produtos, paes, ingredientes });
  h.janela.abrirVendaManual();
  h.$('#vmBaixarEstoque').checked = true;
  h.app.selecionarProdutoCatalogoVendaManual('h');
  h.janela.adicionarProdutoVendaManual();
  h.janela.atualizarVmQtd(0, '3');
  const linhas = h.$('#vmPreviaEstoque').innerHTML;
  assert.match(linhas, /Brioche[\s\S]*Vai ficar[\s\S]*3 un\./);
  assert.match(linhas, /Molho[\s\S]*Atual \(estimado\)[\s\S]*650 g[\s\S]*150 g[\s\S]*500 g/);
  assert.match(linhas, /Alface[\s\S]*Saldo não informado/);
  assert.equal(ingredientes[0].estoqueEstimado, 650);
  assert.equal(paes[0].estoque, 6);
});

test('sugestões em ordem alfabética permitem achar nomes com acento digitando sem acento', () => {
  assert.ok(html.includes('id="vmProdutoCatalogo" role="combobox" aria-autocomplete="list"'));
  const produtos = [
    { id: 'z', nome: 'Zo Água 1 L', categoria: 'Bebidas', preco: 8, custo: 2 },
    { id: 'b', nome: 'Água 500 ml', categoria: 'Bebidas', preco: 4, custo: 2 },
    { id: 'a', nome: 'Abacaxi', categoria: 'Frutas', preco: 5, custo: 1 },
  ];
  const h = tela({ produtos });
  h.janela.abrirVendaManual();
  const busca = h.$('#vmProdutoCatalogo');
  busca.value = 'agua';
  h.app.buscarProdutosVendaManual();
  const sugestoes = h.$('#vmSugestoesCatalogo').innerHTML;
  assert.match(sugestoes, /Água 500 ml[\s\S]*Zo Água 1 L/);
  assert.doesNotMatch(sugestoes, /Abacaxi/);
  assert.equal(h.$('#btnVmAddCatalogo').disabled, true);
  const tecla = key => h.app.navegarCatalogoVendaManual({ key, preventDefault() {} });
  tecla('ArrowDown');
  assert.equal(busca.getAttribute('aria-activedescendant'), 'vmOpcaoCatalogo0');
  tecla('Enter');
  assert.equal(busca.value, 'Água 500 ml');
  assert.equal(h.$('#btnVmAddCatalogo').disabled, false);
  h.janela.adicionarProdutoVendaManual();
  assert.equal(h.janela.vendaItensTemp[0].produtoId, 'b');
  assert.equal(h.janela.vendaItensTemp[0].valor, 4);
  assert.equal(busca.value, '');
});

test('a previsão de estoque ordena nomes mesmo quando os produtos são incluídos em outra ordem', () => {
  const produtos = [
    { id: 'z', nome: 'Zé Cola', estoque: 10 },
    { id: 'a', nome: 'Água', estoque: 10 },
  ];
  const h = tela({ produtos });
  h.janela.abrirVendaManual();
  h.$('#vmBaixarEstoque').checked = true;
  h.janela.vendaItensTemp.push(...produtos.map(p=>({produtoId:p.id,nome:p.nome,qtd:1})));
  h.janela.calcularTotaisVm();
  assert.match(h.$('#vmPreviaEstoque').innerHTML, /Água[\s\S]*Zé Cola/);
});

test('venda antiga vai para o Caixa no dia de Brasília e a tentativa repetida conserva o ID', async () => {
  let tentativas = 0;
  let resolver;
  const h = tela({ salvar: () => { tentativas++; return new Promise(resolve => { resolver = resolve; }); } });
  h.janela.abrirVendaManual();
  assert.equal(h.$('#vmHora').value, '');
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
  assert.notEqual(pedido.horarioInformado, false);
  h.$('#modalVendaManual').classList.remove('aberto');
  h.janela.abrirVendaManual();
  assert.equal(h.$('#vmHora').value, '23:45');
  const nova = h.janela.salvarVendaManual();
  assert.equal(h.historico.length, 1);
  assert.equal(h.historico[0].id, pedido.id);
  resolver({ ok: true });
  await nova;
  assert.equal(tentativas, 2);
  assert.equal(calcular({ historico: h.historico, despesas: [] }, '2025-10', valorDevido).recebido, 3000);
  assert.equal(calcular({ historico: h.historico, despesas: [] }, '2025-11', valorDevido).recebido, 0);
});

test('venda antiga sem horário conserva o dia no Caixa e reabre com a hora em branco', async () => {
  let tentativas=0;
  const h=tela({ salvar:async()=>({ok:++tentativas>1}) });
  h.janela.abrirVendaManual();
  h.$('#vmData').value='2025-10-31';
  h.janela.vendaItensTemp.push({nome:'Produto',qtd:1,valor:15,custo:6});
  await h.janela.salvarVendaManual();
  const [pedido]=h.historico;
  assert.equal(pedido.horarioInformado,false);
  assert.equal(DatasPedido.diaBrasil(pedido.data),'2025-10-31');
  h.$('#modalVendaManual').classList.remove('aberto');
  h.janela.abrirVendaManual();
  assert.equal(h.$('#vmHora').value,'');
  assert.equal(h.$('#vmData').value,'2025-10-31');
  await h.janela.salvarVendaManual();
  assert.equal(h.historico.length,1);
  assert.equal(calcular({historico:h.historico,despesas:[]},'2025-10',valorDevido).recebido,1500);
});

test('venda antiga aplica desconto por item e juros percentuais sobre o líquido, inclusive no Caixa', async () => {
  const h = tela({ salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  h.$('#vmData').value = '2025-10-31';
  h.janela.vendaItensTemp.push(
    { nome: 'Coca-Cola', qtd: 2, valor: 10, custo: 4 },
    { nome: 'Água', qtd: 1, valor: 5, custo: 2 }
  );
  h.janela.atualizarVmDesconto(0, '3,00');
  h.janela.atualizarVmDesconto(1, '6,00');
  h.$('#vmJuros').value = '10';
  h.janela.calcularTotaisVm();
  assert.match(h.$('#vmTotalDisplay').textContent, /18,70/);
  await h.janela.salvarVendaManual();
  const [pedido] = h.historico;
  assert.equal(pedido.subtotalBruto, 25);
  assert.equal(pedido.descontoPedido, 8);
  assert.equal(pedido.jurosPedido, 1.7);
  assert.equal(pedido.total, 18.7);
  assert.equal(pedido.itens[0].descontoItem, 3);
  assert.equal(pedido.itens[1].total, 0);
  assert.equal(pedido.lucro, 8.7);
  assert.equal(calcular({ historico: h.historico, despesas: [] }, '2025-10', valorDevido).recebido, 1870);
});

test('busca pelo telefone distingue clientes com o mesmo nome e salva o ID escolhido', async () => {
  const clientes = [
    { id: 1, numero: 12, nome: 'João Silva', telefone: '(37) 99100-1414' },
    { id: 2, numero: 18, nome: 'João Silva', telefone: '(37) 99100-1515' },
  ];
  const h = tela({ clientes, salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  h.$('#vmCliente').value = 'joao';
  h.app.buscarClientesVendaManual();
  assert.match(h.$('#vmSugestoesCliente').innerHTML, /1414[\s\S]*1515/);
  h.$('#vmCliente').value = '1515';
  h.app.buscarClientesVendaManual();
  assert.doesNotMatch(h.$('#vmSugestoesCliente').innerHTML, /1414/);
  h.app.selecionarClienteVendaManual('2');
  assert.equal(h.$('#vmCliente').value, 'João Silva');
  h.janela.vendaItensTemp.push({ nome: 'Coca-Cola', qtd: 1, valor: 10, custo: 4 });
  await h.janela.salvarVendaManual();
  assert.equal(h.historico[0].clienteId, 2);
  assert.equal(h.historico[0].clienteNumero, 18);
});

test('selecionar produtos do catálogo preenche a venda antiga e permite corrigir o preço da época', async () => {
  const produtos = [
    { id: 'refri', nome: 'Refrigerante 2 L', preco: 13, custo: 8, estoque: 0 },
    { id: 'agua', nome: 'Água 500 ml', preco: 4, custo: 2, estoque: 7 },
  ];
  const h = tela({ produtos, salvar: async () => ({ ok: true }) });
  h.janela.abrirVendaManual();
  const seletor = h.$('#vmProdutoCatalogo');
  h.app.mostrarSugestoesVendaManual();
  assert.match(h.$('#vmSugestoesCatalogo').innerHTML, /Água 500 ml[\s\S]*Refrigerante 2 L/);
  h.app.selecionarProdutoCatalogoVendaManual('refri');
  h.janela.adicionarProdutoVendaManual();
  assert.equal(seletor.value, '');
  assert.deepEqual(h.janela.vendaItensTemp[0], { produtoId: 'refri', nome: 'Refrigerante 2 L', qtd: 1, valor: 13, custo: 8 });
  h.app.selecionarProdutoCatalogoVendaManual('agua');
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
  h.app.selecionarProdutoCatalogoVendaManual('coca');
  h.janela.adicionarProdutoVendaManual();
  h.app.selecionarProdutoCatalogoVendaManual('coca');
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
    h.app.selecionarProdutoCatalogoVendaManual(produto.id);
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
  h.app.selecionarProdutoCatalogoVendaManual('coca');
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
