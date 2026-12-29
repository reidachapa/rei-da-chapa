"""Markup e handlers do caixa real, adaptadores locais sem estoque ou rede."""
from catalogo_mobile import browser,sync_playwright
import re
from pathlib import Path
html=Path('index.html').read_text()
def trecho(a,b):
    i=html.index(a)
    return html[i:html.index(b,i)]
css=''.join(re.findall(r'<style[^>]*>.*?</style>',html[:html.index('<div id="modalDetalhes"')],re.S))
def testar(pw,engine,w):
    b=browser(pw,engine)
    p=b.new_page(viewport={'width':w,'height':710},is_mobile=True,has_touch=True,service_workers='block')
    p.route('**/*',lambda r:r.abort())
    p.route('http://127.0.0.1:43829/caixa',lambda r:r.fulfill(content_type='text/html',body='<!doctype html>'))
    p.goto('http://127.0.0.1:43829/caixa')
    p.set_default_timeout(4000)
    erros=[]
    p.on('pageerror',lambda e:erros.append(str(e)))
    p.set_content('<meta name="viewport" content="width=device-width,initial-scale=1">'+css+
        trecho('<button type="button" id="btnFinalizar"','</button>').replace(' disabled','')+'</button>'+
        trecho('<div id="modalFinalizar"','<div id="modalReceberPagamento"'))
    p.add_script_tag(content="""
    const $=s=>document.querySelector(s),$$=s=>document.querySelectorAll(s);
    let carrinho={x:1},tipoSelecionado,pgtoSelecionado,pagamentosAtuais,clienteSelecionadoId,checkoutPago=false;
    const TAXA_ENTREGA_PADRAO=0,prepararNovoEnderecoCheckout=()=>{},atualizarTotalModal=()=>{};
    const entrega=()=>({modalidade:'entrega',taxaOriginalCentavos:999});
    window.catalogoPedidosPDV={entrega,taxaRascunho:()=>null,
      comprador:()=>({nome:'Ana Exemplo',telefone:'5511987654321',recebedor:'João Pinto',endereco:'Rua Teste 55'}),
      prepararCheckout:async()=>({exigeConferencia:true,id:'pedido1',referencia:'ABC',provaPosse:'teste'})};
    const moeda=String, toast=m=>window.aviso=m,alert=toast,lerMoeda=()=>0;
    const clientes=[{nome:'Ana Exemplo',telefone:'11910000000',numero:1,id:'a'}],pedidos=[],produtos=[];
    let proximoNumeroCliente=2,checkoutFinalizando=false,checkoutPedidoPendente=null,contadores={geral:0},lojaAtivaId='l1';
    const valoresModalPedido=()=>({total:1999,subtotal:1000,taxaEntrega:999}),registroEntregaCatalogo=entrega;
    const reservarNumeroPedidoCompartilhado=async()=>({numero:10,numeroDia:1,dataRef:'teste'}),clonarDadosEstado=structuredClone;
    const getItemCarrinho=()=>({produto:{id:'x',nome:'Teste'}}),precoVendaUnitarioCarrinho=()=>({base:10,extra:0,total:10});
    const custoItem=()=>2,calcularDiferencas=()=>({adicionados:[],removidos:[]}),vendaComCombo=()=>false;
    let baixas=0,salvos=0;
    const aplicarBaixaEstoqueCheckout=()=>{baixas++;return []},gravarCheckoutPendenteLocal=()=>true,
      mostrarAvisoCheckoutPendente=()=>{},salvar=async()=>({ok:++salvos>1}),reconciliarCheckoutCatalogo=async()=>false,
      concluirCheckoutSalvo=()=>{checkoutPedidoPendente=null};
    """+trecho('function abrirEntregaCatalogo()', 'function atualizarTotalModal(')+
    trecho('function numeroComprador(', 'function atualizarResumoPgto(')+
    trecho('function abrirModalFinalizarSeguro(', 'function bloquearFechamentoCheckout(')+
    trecho('function travarCamposCheckout(', 'function concluirCheckoutSalvo(')+
    trecho("$('#btnConfirmarPedido').addEventListener('click',async", "window.addEventListener('reiChapaDadosCarregados'"))
    assert not erros,erros
    p.click('#btnFinalizar')
    assert p.is_visible('#conferirComprador') and p.input_value('#inpRua')=='Rua Teste 55'
    assert p.input_value('#inpCliente')=='Ana Exemplo'
    p.fill('#remetentePedido','11900001111')
    p.select_option('#usoTelefone','nao')
    assert p.is_disabled('#aceitarFicha')
    p.fill('#remetentePedido','11987654321')
    p.select_option('#usoTelefone','sim')
    assert p.is_disabled('#aceitarFicha')
    p.select_option('#usoTelefone','nao')
    p.check('#aceitarFicha')
    p.fill('#inpNumero','55')
    p.click('#btnConfirmarPedido')
    assert p.evaluate('salvos===1 && pedidos.length===1 && clientes.length===2'),p.evaluate('[window.aviso,salvos]')
    p.click('#btnConfirmarPedido')
    assert p.evaluate('salvos===2 && baixas===1 && pedidos.length===1 && clientes.length===2')
    assert p.evaluate("clientes[1].numero===2 && clientes[1].codigoCliente===2 && !clientes[1].enderecos.length && pedidos[0].enderecoNumero==='55' && pedidos[0].recebedor==='João Pinto' && pedidos[0].clienteId===clientes[1].id")
    assert not erros,erros
    print(engine,w,'caixa, presente, homônimo, conferência, falha e retomada OK')
    b.close()
with sync_playwright() as pw:
    testar(pw,'chromium',320)
    testar(pw,'webkit',390)
