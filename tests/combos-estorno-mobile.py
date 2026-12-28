"""Ponte local para o teste Node. Não usa credenciais ou requisições reais."""
from pathlib import Path
import json,sys,re,os
from playwright.sync_api import sync_playwright
html=Path('index.html').read_text()
def trecho(a,b):
    inicio=html.index(a)
    return html[inicio:html.index(b,inicio)]
dados=json.loads(input())
def rpc(acao,args):
    print(json.dumps([acao,args]),flush=True)
    return json.loads(input())
with sync_playwright() as pw:
    engine=os.getenv('REI_BROWSER','chromium')
    b=getattr(pw,engine).launch(executable_path=os.getenv(engine.upper()+'_BIN'))
    p=b.new_page(viewport={'width':360,'height':760},is_mobile=True,has_touch=True)
    p.set_default_timeout(3500)
    p.route('**/*',lambda r:r.abort())
    p.expose_function('rpcLocal',rpc)
    p.on('pageerror',lambda err:print(err,file=sys.stderr))
    css=''.join(re.findall(r'<style[^>]*>.*?</style>',html[:html.index('<div id="modalDetalhes"')],re.S))
    p.set_content('<meta name="viewport" content="width=device-width,initial-scale=1">'+css+
      '<div id="histStats"></div><div id="histCombos"></div><div id="histLista"></div><output id="aviso"></output>'+
      trecho('<div id="modalDetalhes"','<button type="button" class="btn-primario btn-imprimir" id="btnReimprimirDet"')+
      '<button id="btnReimprimirDet"></button></div></div></div>')
    p.evaluate('(d)=>window.ficticio=d',dados)
    p.add_script_tag(content="""
      const $=s=>document.querySelector(s), souGerente=()=>true, lojaAtivaId='l1', supa={rpc:rpcLocal};
      const estadoLocalSujo=false,salvandoRemoto=false,estadoBaseSincronizado={},cacheHistoricoVendas={revisao:ficticio.revisao};
      let historico=[ficticio.venda],pedidos=[],histFiltro='todos';
      const numeroPedidoExibicao=p=>p.numero,numeroPedidoNoHistorico=numeroPedidoExibicao;
      const labelPagamentosResumo=()=>({cls:'',txt:'Dinheiro'}),pagamentosDoPedido=p=>p.pagamentos;
      const numerosPedidosHistorico=()=>null,pedidosFiltradosHist=()=>historico,periodoHist=()=>({label:'Teste'});
      const paginarHistorico=a=>a,referenciaPublicaNoPDV=p=>p.catalogoReferencia;
      const nomeIng=id=>id,iconeIng=()=>"";
      const moeda=v=>'R$ '+Number(v).toFixed(2),esc=String,pad=String,toast=m=>$('#aviso').textContent=m;
      async function baixarDoServidor(){historico=await rpcLocal('historico',{});return {ok:true}}
    """+trecho('function resumoCombos','function paginarHistorico')+
    trecho("$('#histLista').addEventListener",'let editandoHistId = null;')+
    html[html.index('function vendaComCombo'):html.index('}',html.index('function vendaComCombo'))+1]+
    trecho('function acharPedidoHist','function excluirPedidoHist')+
    trecho('function abrirDetalhesPedido(id)',"$('#btnExcluirDet').addEventListener")+';renderHistorico();')
    p.click('#histLista [data-acao=ver]')
    assert not p.locator('#btnExcluirDet').is_visible()
    aberto=False
    def confirmar(dialog):
        if 'ainda está aberto' in dialog.message and not aberto:
            dialog.dismiss()
            return
        assert 'ainda está aberto' in dialog.message or format(dados['venda']['total'],'.2f') in dialog.message
        dialog.accept()
    p.on('dialog',confirmar)
    p.click('#btnEstornarCombo')
    p.wait_for_function("document.querySelector('#aviso').textContent.includes('Estorno cancelado')")
    assert p.locator('.hist-card').count()==1
    aberto=True
    p.click('#btnEstornarCombo')
    p.wait_for_function("document.querySelector('#aviso').textContent.includes('Venda estornada')")
    assert p.locator('.hist-card').count()==0
    b.close()
