"""Executar da raiz com Python + Playwright. Todas as requisições são locais."""
import os
from pathlib import Path
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

URL = 'http://127.0.0.1:43829/'
ROOT = Path('cardapio')
def browser(pw, engine):
    kind = getattr(pw, engine)
    path = os.getenv(engine.upper()+'_BIN') or kind.executable_path
    return kind.launch(executable_path=path)

def page_for(b, width=390, height=844, state='aberto', notice=False, fee=None, contexto=None):
    p = contexto.new_page() if contexto else b.new_page(viewport={'width':width,'height':height},is_mobile=True,
                   has_touch=True,service_workers='block',locale='pt-BR')
    # WebKit não carrega nem a navegação interceptada com set_offline.
    if b.browser_type.name=='chromium': p.context.set_offline(True)
    p.context.route('**/*',lambda r:r.abort())
    p.add_init_script('window.open=()=>null')
    p.set_default_timeout(6000)
    requests = []
    errors = []
    p.on('pageerror',lambda e: errors.append(str(e)))
    def route(r):
        req = r.request
        path = urlsplit(req.url).path
        if not req.url.startswith(URL): return r.abort()
        if path=='/aviso.js':
            import re
            js=re.sub(r"const endpoint = .*?;", "const endpoint = location.origin+'/rei_catalogo_aviso';", (ROOT/'aviso.js').read_text())
            js=re.sub(r"const publica = .*?;", "const publica = 'teste';", js)
            return r.fulfill(body=js,content_type='application/javascript')
        if req.url.startswith(URL):
            file = ROOT/(path.strip('/') or 'index.html')
            if file.is_file():
                if file.suffix=='.mp4':
                    requests.append('vídeo')
                    data=file.read_bytes()
                    headers={'Accept-Ranges':'bytes','Content-Type':'video/mp4'}
                    if 'range' in req.headers:
                        start,end=req.headers['range'].split('=')[1].split('-')
                        start,end=int(start or 0),min(int(end or len(data)-1),len(data)-1)
                        headers['Content-Range']=f'bytes {start}-{end}/{len(data)}'
                        return r.fulfill(status=206,body=data[start:end+1],headers=headers)
                    return r.fulfill(body=data,headers=headers)
                return r.fulfill(path=file)
        if path.endswith('/rei_catalogo_aviso'):
            return r.fulfill(json=[dict(ativo=notice,texto='Aviso fictício',dias=127,inicio='18:00',fim='23:30')])
        if req.method=='POST':
            action=req.post_data_json['action']
            requests.append(action)
            if action=='catalog':
                items=[dict(id=str(i),nome=name,preco=500+i*100,categoria='Lanches',
                            vendaDireta=True,quantidadeDisponivel=8) for i,name in enumerate(
                            ['Suco de uva','Biscoito','Água mineral','Chocolate','Pipoca','Sanduíche']*5)]
                items[0]['unidadesPorFardo']=6
                items[5].update(vendaDireta=False,adicionais=[dict(id='extra',nome='Queijo',preco=200,quantidadeDisponivel=2)])
                return r.fulfill(json=dict(produtos=items,atendimento=dict(estado=state)))
            if action=='deliveryQuote': return r.fulfill(json=dict(configurada=fee is not None,taxaEntrega=fee))
        r.abort()
    p.route('**/*',route)
    return p,requests,errors

def load(p,url=URL):
    p.goto(url)
    p.wait_for_selector('#menuItems > *',state='attached')
    p.wait_for_timeout(400)
    return p.evaluate('[scrollY, document.querySelector("#cart").getBoundingClientRect().top,document.activeElement.id]')

def test_recebimento(pw,engine):
    b=browser(pw,engine)
    p,req,errors=page_for(b,320,568,fee=300)
    load(p)
    p.click('#entendiPrivacidade')
    p.locator('#verTutorial').scroll_into_view_if_needed()
    assert p.evaluate('pularTutorial.getBoundingClientRect().top>=0 && tutorial.scrollWidth<=tutorial.clientWidth')
    p.click('#pularTutorial')
    p.locator('[aria-label="Adicionar Suco de uva"]').first.click()
    p.locator('[aria-label="Adicionar Biscoito"]').first.click()
    p.click('#mobileCart')
    p.click('#sendOrder')
    assert not p.locator('[name=orderMode]:checked').count()
    p.check('#deliveryMode')
    assert '3,00' in p.inner_text('#deliveryFee') and '14,00' in p.inner_text('#orderTotal')
    p.check('[name=orderMode][value=retirada]')
    assert '0,00' in p.inner_text('#deliveryFee') and '11,00' in p.inner_text('#orderTotal')
    assert not errors and 'create' not in req and 'vídeo' not in req
    print(engine,320,'recebimento OK',flush=True)
    b.close()

def test_mobile(pw,engine,w,h):
    b=browser(pw,engine)
    p,req,errors=page_for(b,w,h,notice=True)
    assert load(p)[0]==0
    assert p.locator('#barraPrivacidade:modal').is_visible()
    assert p.locator('#barraPrivacidade a').get_attribute('href')=='privacidade.html'
    p.keyboard.press('Escape')
    assert p.locator('#barraPrivacidade:modal').is_visible()
    p.click('#entendiPrivacidade')
    assert p.locator('#tutorial:modal').is_visible()
    assert p.locator('#videoTutorial').get_attribute('src') is None
    assert p.locator('#passosTutorial li').count()==5
    steps=p.locator("#passosTutorial li").all_inner_texts()
    assert all(s in steps[2] for s in ("Como deseja receber?", "Retirada", "Entrega"))
    assert "Enviar pedido" in steps[1] and "Continuar no WhatsApp" in steps[3] and "Enviar no WhatsApp" in steps[4]
    assert '30 s' in p.inner_text('#verTutorial')
    p.click('#pularTutorial')
    p.wait_for_function("localStorage.getItem('rei.tutorialPedido')==='2'")
    assert p.evaluate('scrollY')==0 and 'vídeo' not in req
    assert p.locator('#recadoLoja').inner_text()=='Aviso fictício'
    assert '18h às 23h30' in p.locator('#verHorario').inner_text()
    p.click('#verHorario')
    assert '18h às 23h30' in p.locator('#avisoHorario').inner_text()
    assert 'Aberto' in p.locator('#avisoTitulo').inner_text()
    p.click('#avisoContinuar')
    p.reload()
    p.wait_for_selector('#menuItems > *')
    assert p.evaluate('scrollY')==0 and p.locator('dialog[open]').count()==0
    assert 'vídeo' not in req
    p.locator('[aria-label="Adicionar Suco de uva"]').first.click()
    p.click('#mobileCart')
    p.wait_for_timeout(1300)
    assert p.evaluate('scrollY')>1000 and p.locator('#cartCount').inner_text().startswith('1')
    p.click('#reverTutorial')
    p.click('#verTutorial')
    p.wait_for_timeout(900)
    print(engine,'reprodução',p.evaluate('[videoTutorial.currentTime,videoTutorial.readyState,videoTutorial.error?.message]'),flush=True)
    assert p.evaluate('videoTutorial.currentTime>0 && !videoTutorial.error && Math.abs(videoTutorial.duration-30)<.1')
    assert p.locator('#pularTutorial').is_visible()
    p.evaluate('videoTutorial.currentTime=videoTutorial.duration-1')
    p.wait_for_function("pularTutorial.textContent==='Continuar'",timeout=38000)
    p.click('#pularTutorial')
    assert p.locator('#cartCount').inner_text().startswith('1')
    assert not errors and 'create' not in req, (errors,req)
    for state,label in [('fechado','Fechado'),('pausado','Pedidos pausados')]:
        p2,calls,errs=page_for(b,w,h,state)
        p2.add_init_script("localStorage.setItem('rei.cienciaPrivacidade','1')")
        assert load(p2,URL+'?origem=teste')[0]==0
        assert p2.locator('#tutorial:modal').is_visible()
        p2.click('#pularTutorial')
        assert label in p2.locator('#verHorario').inner_text()
        assert 'vídeo' not in calls and 'create' not in calls and not errs
        p2.close()
    p3,_,_=page_for(b,w,h)
    p3.add_init_script("localStorage.setItem('rei.cienciaPrivacidade','1');localStorage.setItem('rei.tutorialPedido','2')")
    load(p3,URL+'#cart')
    p3.wait_for_function('window.scrollY>1000')
    p3.wait_for_timeout(500)
    p3.evaluate("scrollTo({top:1200,behavior:'instant'})")
    p3.wait_for_timeout(100)
    p3.goto(URL+'privacidade.html')
    p3.go_back()
    p3.wait_for_timeout(500)
    print(engine,'voltar com #cart',p3.evaluate('scrollY'),flush=True)
    assert abs(p3.evaluate('scrollY')-1200)<16
    p3.goto(URL)
    p3.wait_for_selector('#menuItems > *')
    p3.evaluate("scrollTo({top:1400,behavior:'instant'})")
    p3.wait_for_timeout(100)
    p3.goto(URL+'privacidade.html')
    p3.go_back()
    p3.wait_for_timeout(500)
    assert abs(p3.evaluate('scrollY')-1400)<16
    print(engine,'OK',flush=True)
    b.close()

def test_quantidade(pw,engine,w,h):
    b=browser(pw,engine)
    p,req,errors=page_for(b,w,h)
    p.add_init_script("localStorage.setItem('rei.cienciaPrivacidade','1');localStorage.setItem('rei.tutorialPedido','2')")
    load(p)
    card=p.locator('[data-produto-id="0"]')
    def abrir(i,n):
        p.locator(f'[data-produto-id="{i}"] .product-photo').click()
        assert p.inner_text('#detailQuantity')==str(n), (engine,i,p.inner_text('#detailQuantity'),n)
    def fechar():
        p.click('#productDialog [data-close-dialog]')
    def conferir(n):
        assert card.locator('output').inner_text()==str(n)
    conferir(0)
    for _ in range(3): card.locator('[aria-label="Adicionar Suco de uva"]').click()
    abrir(0,3)
    p.click('#detailMinus')
    fechar()
    conferir(2)
    abrir(1,0)
    fechar()
    abrir(0,2)
    p.click('#addToCart')
    conferir(2)
    abrir(0,2)
    p.check('#detailFormato [value=fardo]')
    assert p.inner_text('#detailQuantity')=='0'
    p.click('#detailPlus')
    assert p.is_disabled('#detailPlus') and '30,00' in p.inner_text('#detailPrice')
    p.check('#detailFormatoUnidade')
    assert p.inner_text('#detailQuantity')=='2' and p.is_disabled('#detailPlus')
    fechar()
    assert '40,00' in p.inner_text('#cartSubtotal')
    abrir(0,2)
    p.check('#detailFormato [value=fardo]')
    assert p.inner_text('#detailQuantity')=='1'
    p.click('#detailMinus')
    p.check('#detailFormatoUnidade')
    for _ in range(2): p.click('#detailMinus')
    assert p.is_disabled('#detailMinus')
    fechar()
    conferir(0)
    assert p.is_hidden('#mobileCart')
    abrir(0,0)
    p.click('#addToCart')
    conferir(1)
    abrir(5,1)
    p.check('#detailAddons input')
    p.click('#detailPlus')
    p.click('#addToCart')
    assert '29,00' in p.inner_text('#cartSubtotal')
    assert 'create' not in req and not errors, (req,errors)
    print(engine,w,'quantidades OK',flush=True)
    b.close()

if __name__=='__main__':
    with sync_playwright() as pw:
        for args in [('chromium',320,568),('webkit',390,844)]:
            test_recebimento(pw,args[0])
            test_quantidade(pw,*args)
            test_mobile(pw,*args)
        test_quantidade(pw,'webkit',320,568)
