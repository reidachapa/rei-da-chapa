import os
from playwright.sync_api import sync_playwright
import re
html=open('index.html').read()
markup=''.join(re.findall(r'<style[^>]*>.*?</style>',html,re.S))+html.split('<div id="modalPedidosCatalogo"')[1].split('<style>')[0]
markup=markup.replace('</style> class="modal"', '</style><div id="modalPedidosCatalogo" class="modal"')
with sync_playwright() as pw:
 for engine in [pw.chromium,pw.webkit]:
  browser=engine.launch(executable_path=os.getenv('CHROMIUM_BIN')) if engine.name=='chromium' else engine.launch(executable_path=engine.executable_path)
  for w in [320,390,1280]:
   p=browser.new_page(viewport={'width':w,'height':740})
   p.route('**/*',lambda r:r.abort())
   p.set_default_timeout(2500)
   p.set_content('<button id="btnPedidosCatalogo"></button><span id="referenciaPedidoCatalogo"></span><button id="btnLimpar"></button>'+markup)
   p.add_script_tag(path='catalogo-pedidos-pdv.js')
   p.evaluate("""()=>{window.g=true;window.fetch=async(u,o)=>Response.json({pedidos:JSON.parse(o.body).action==='history'?[{referencia:'FICTICIO',criadoEm:new Date(),situacao:'Encerrado'},{referencia:'FICTICIO2',criadoEm:new Date(),situacao:'Descartado',autor:'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee',descartadoEm:new Date()}]:[]});window.api=CatalogoPedidosPDV.iniciarPDV({token:()=> 'teste',gerente:()=>g,disponivel:()=>true})}""")
   p.click('#btnPedidosCatalogo')
   p.get_by_text('Encerrados e expirados',exact=True).click()
   p.get_by_text('Autoria não registrada',exact=False).wait_for()
   assert p.locator('#listaPedidosCatalogo').evaluate('e=>e.scrollWidth<=e.clientWidth+1')
   p.get_by_text('Voltar à fila',exact=True).click()
   p.evaluate('g=false;api.desenhar()')
   assert not p.get_by_text('Encerrados e expirados',exact=True).is_visible()
   print(engine.name,w,'ok')
   p.close()
  browser.close()
