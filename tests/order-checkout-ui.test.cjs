const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const AjustesPedido = require('../order-adjustments.js');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g,'\n');
function source(name, end) {
  const start = html.indexOf('function ' + name + '(');
  const finish = html.indexOf(end, start);
  assert(start >= 0 && finish > start, name + ' source exists');
  return html.slice(start, finish);
}
const currency = source('lerMoeda', '\nfunction lerQuantidade');
const pricing = source('calcularTotalCarrinho', '\nfunction chaveTentativaCheckout');
const opening = source('numeroComprador', '\nfunction atualizarResumoPgto');
const paymentSummary = source('atualizarResumoPgto', '\nlet checkoutPago');
const fillPayment = source('preencherPagamentoAoSelecionar', "\n$$('#pgtoMultiplo .pgto-linha')");
function element(dataset={}) {
  const classes = new Set();
  return { value:'', dataset, textContent:'', style:{}, addEventListener(){},setAttribute(){},
    classList:{contains:k=>classes.has(k),add:k=>classes.add(k),remove:k=>classes.delete(k),toggle(k,force){if(force)classes.add(k);else classes.delete(k)}} };
}
function app(cart={produto:2},catalogoPedidosPDV) {
  const nodes={};
  const $ = selector => nodes[selector] || (nodes[selector]=element());
  const payments=['pix','dinheiro','debito','credito'].map(pgto=>element({pgto}));
  const rows=payments.map(p=>element({pgto:p.dataset.pgto}));
  const types=['retirada','entrega'].map(tipo=>element({tipo}));
  const $$ = selector => {
    if(selector==='#pgtoMultiplo .pgto-input')return payments;
    if(selector==='#pgtoMultiplo .pgto-linha')return rows;
    if(selector==='#opcoesTipo .opcao')return types;
    throw new Error('unexpected collection selector '+selector);
  };
  const deps={$, $$, cart, AjustesPedido, catalogoPedidosPDV};
  const functions=new Function('deps', `
    var $=deps.$,$$=deps.$$,carrinho=deps.cart,window={AjustesPedido:deps.AjustesPedido,catalogoPedidosPDV:deps.catalogoPedidosPDV,pdvAuth:{operadorId:()=>"operador-teste"}};
    var document={querySelectorAll:deps.$$}, clientes=deps.catalogoPedidosPDV?.fichas||[];
    var tipoSelecionado='entrega',pgtoSelecionado='pix',pagamentosAtuais={},clienteSelecionadoId=null,TAXA_ENTREGA_PADRAO=5;
    function getItemCarrinho(){return {produto:{preco:20},ings:{}}}
    function precoExtraItem(){return 0}
    function moeda(n){return 'R$ '+Number(n).toFixed(2).replace('.',',')}
    function prepararNovoEnderecoCheckout(){}
    ${currency}
    ${pricing}
    ${opening}
    ${paymentSummary}
    ${fillPayment}
    return {confirmarFicha,atualizarConferencia,registroEntregaCatalogo,abrirModalFinalizar,valoresModalPedido,atualizarTotalModal,preencherPagamentoAoSelecionar,tipo(tipo){tipoSelecionado=tipo}};
  `)(deps);
  return {functions,nodes,$,payments,types};
}

test('abrir fechamento com carrinho limpa juros anteriores e todos os pagamentos sem erro', () => {
  const h=app();
  h.$('#inpDescontoPedido').value='7,00';
  h.$('#inpJurosPedido').value='4,00';
  h.payments.forEach(p=>{p.value='10,00';p.dataset.autoPreenchido='1'});
  assert.doesNotThrow(()=>h.functions.abrirModalFinalizar());
  assert(h.$('#modalFinalizar').classList.contains('aberto'));
  assert.equal(h.$('#inpDescontoPedido').value,'');
  assert.equal(h.$('#inpJurosPedido').value,'');
  assert.equal(h.$('#modalTotal').textContent,'R$ 40,00');
  assert(h.payments.every(p=>p.value===''&&!p.dataset.autoPreenchido));
  assert.equal(h.$('#campoTaxa').style.display,'none');
});

test('carrinho vazio não abre fechamento',()=>{
  const h=app({});
  h.functions.abrirModalFinalizar();
  assert(!h.$('#modalFinalizar').classList.contains('aberto'));
});

test('juros em percentual incidem sobre os itens com desconto e aparecem em reais na prévia',()=>{
  const h=app();h.functions.abrirModalFinalizar();
  h.functions.tipo('entrega');h.$('#inpTaxaEntrega').value='5,00';h.$('#inpDescontoPedido').value='3,00';
  h.$('#inpJurosPedido').value='5,00';h.functions.atualizarTotalModal();
  assert.equal(h.$('#modalTotal').textContent,'R$ 43,85');
  assert.equal(h.functions.valoresModalPedido().jurosPedido,1.85);
  assert.match(h.$('#valorJurosPedido').textContent,/R\$ 1,85/);
  assert.equal(h.functions.valoresModalPedido().descontoPedido,3);
  h.$('#inpDescontoPedido').value='7,00';h.functions.atualizarTotalModal();
  assert.equal(h.$('#modalTotal').textContent,'R$ 39,65');
  assert.equal(h.$('#inpJurosPedido').value,'5,00');
  assert.equal(h.functions.valoresModalPedido().jurosPedido,1.65);
});

test('a prévia informa juros inválidos e o fechamento recusa o valor',()=>{
  const h=app();h.functions.abrirModalFinalizar();
  h.$('#inpJurosPedido').value='dez';
  h.functions.atualizarTotalModal();
  assert.match(h.$('#valorJurosPedido').textContent,/percentual/i);
  assert.throws(()=>h.functions.valoresModalPedido(),/percentual/i);
});

test('pagamento automático acompanha juros e conserva divisão digitada em outro método',()=>{
  const h=app();h.functions.abrirModalFinalizar();
  h.functions.tipo('entrega');h.$('#inpTaxaEntrega').value='5,00';h.functions.atualizarTotalModal();
  const pix=h.payments.find(p=>p.dataset.pgto==='pix'),debito=h.payments.find(p=>p.dataset.pgto==='debito');
  h.functions.preencherPagamentoAoSelecionar(pix);
  assert.equal(pix.value,'45,00');
  h.$('#inpJurosPedido').value='3,00';h.functions.atualizarTotalModal();
  assert.equal(pix.value,'46,20');
  assert.match(h.$('#pgtoResumo').textContent,/Total pago: R\$ 46,20/);
  debito.value='10,00';h.functions.atualizarTotalModal();
  assert.equal(pix.value,'36,20');
  h.$('#inpDescontoPedido').value='3,00';h.functions.atualizarTotalModal();
  assert.equal(pix.value,'33,11');assert.equal(debito.value,'10,00');
  assert.equal(h.$('#inpJurosPedido').value,'3,00');
  assert.match(h.$('#pgtoResumo').textContent,/Total pago: R\$ 43,11/);
});

test('checkout preserva a tarifa do envio e exige aviso a cada aumento',()=>{
  const original={modalidade:'entrega',taxaOriginalCentavos:499,horarioTarifa:'2026-12-05T23:58:00-03:00'};
  let rascunho=null;
  const h=app({produto:1},{temAtendimento:()=>false,entrega:()=>original,taxaRascunho:()=>rascunho});
  h.functions.abrirModalFinalizar();
  assert.equal(h.$('#inpTaxaEntrega').value,'4,99');
  assert.equal(h.$('#modalTotal').textContent,'R$ 24,99');
  assert(h.types.every(t=>t.disabled));
  rascunho=600;
  h.$('#modalFinalizar').classList.remove('aberto');
  h.functions.abrirModalFinalizar();
  assert.equal(h.$('#modalTotal').textContent,'R$ 26,00');
  const registrar=()=>h.functions.registroEntregaCatalogo(h.functions.valoresModalPedido());
  assert.throws(registrar,/avisou/);
  h.$('#aviseiTaxaCatalogo').checked=true;
  assert.deepEqual(registrar(),{...original,taxaFinalCentavos:600,operadorId:'operador-teste',clienteAvisado:true});
  assert.deepEqual(registrar(),registrar());
  assert.equal(original.taxaOriginalCentavos,499);
});

test('PDV confere o remetente e preserva a ficha, separando o presente',()=>{
  const ficha={nome:'João Pinto',telefone:'(11) 98765-4321',numero:9,id:'orig'};
  const h=app({p:1},{fichas:[ficha],entrega:()=>null,comprador:()=>({
    telefone:'5511987654321',nome:'João Pnto',recebedor:'Ana',endereco:'Rua Dez'})});
  h.functions.abrirModalFinalizar();
  assert.equal(h.$('#inpCliente').value,'João Pnto');
  assert.equal(h.$('#inpRua').value,'Rua Dez');
  assert.match(h.$('#destinoPedido').textContent,/Ana/);
  assert.throws(()=>h.functions.confirmarFicha());
  h.$('#remetentePedido').value='11987654321';
  h.$('#usoTelefone').value='nao';
  h.functions.atualizarConferencia();
  assert.throws(()=>h.functions.confirmarFicha());
  h.$('#aceitarFicha').checked=true;
  assert.equal(h.functions.confirmarFicha().decisao.clienteId,'orig');
  h.$('#usoTelefone').value='sim';
  assert.throws(()=>h.functions.confirmarFicha());
});
