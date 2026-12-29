"""Sem rede. Duas abas no mesmo perfil, fechamento antes de receber a resposta."""
from catalogo_mobile import browser,page_for,load,sync_playwright
import json

def testar(pw,engine):
    b=browser(pw,engine)
    ctx=b.new_context(viewport={'width':340,'height':675},is_mobile=True,has_touch=True,service_workers='block')
    ctx.add_init_script("""localStorage.setItem('rei.cienciaPrivacidade','1');localStorage.setItem('rei.tutorialPedido','2')""")
    feitos=[]; consultas=[]; situacao=['ausente']; pendentes=[]; logs=[]
    def api(r):
        d=r.request.post_data_json
        if d['action']=='checkout':
            feitos.append(d)
            situacao[0]='recebido'
            pendentes.append(r)
            return
        if d['action']=='recoverCheckout':
            consultas.append(d)
            if situacao[0]!='recebido':return r.fulfill(json=dict(estado=situacao[0]))
            return r.fulfill(json=dict(estado='recebido',referencia='DEMO123',modalidade='retirada',
                    subtotalItens=500,taxaEntrega=0,totalComEntrega=500))
        return r.fallback()
    def abrir():
        p,req,errors=page_for(b,fee=999,contexto=ctx)
        p.on('console',lambda m:logs.append(m.text))
        p.route('**/__cardapio',api)
        load(p)
        return p
    def preencher(p,entrega):
        p.locator('[aria-label="Adicionar Suco de uva"]').first.click()
        p.click('#mobileCart')
        p.click('#sendOrder')
        p.check('#deliveryMode' if entrega else '[value=retirada]')
        p.fill('#buyerName','Luiza Teste' if entrega else 'Pedro Modelo')
        p.fill('#buyerPhone','11987654321')
        if entrega:p.fill('#destination','Rua Exemplo 33')
    um=abrir()
    dois=abrir()
    preencher(um,False);preencher(dois,True)
    um.click('#confirmCheckout')
    um.wait_for_timeout(200)
    assert len(feitos)==1
    salvo=um.evaluate('JSON.stringify(localStorage)')
    assert set(json.loads(json.loads(salvo)['rei.checkout.v1']))=={'requestId','chaveRetomada'}
    um.close()
    for r in pendentes:
        try:r.abort()
        except Exception:pass
    dois.click('#confirmCheckout')
    dois.wait_for_selector('#retomadaPedido')
    dois.wait_for_selector('#checkout',state='hidden')
    assert not dois.is_visible('#checkout') and len(feitos)==1
    dois.close()
    volta=abrir()
    volta.wait_for_selector('#continuarConversa')
    assert 'DEMO123' in volta.inner_text('#resumoRetomada')
    assert volta.evaluate('scrollY')==0
    volta.evaluate("window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true}))")
    volta.wait_for_timeout(250)
    assert len(consultas)>=3 and len(feitos)==1
    for d in consultas:
        assert d['requestId']==feitos[0]['requestId'] and d['chaveRetomada']==feitos[0]['chaveRetomada']
        assert set(d)=={'requestId','chaveRetomada','action'}
    for dado in ['Pedro','Luiza','11987654321','Rua Exemplo']:
        assert dado not in salvo+str(logs)+volta.get_attribute('#continuarConversa','href')
    situacao[0]='expirado'
    volta.reload()
    volta.wait_for_function("resumoRetomada.textContent.includes('prazo')")
    assert volta.is_hidden('#continuarConversa') and len(feitos)==1
    volta.once('dialog',lambda d:d.accept())
    volta.click('#novaSacola')
    volta.wait_for_function("!localStorage.getItem('rei.checkout.v1')")
    assert not volta.is_visible('#retomadaPedido')
    b.close()
    print(engine,'duas abas, alteração, resposta perdida, reabertura, retorno e expiração OK',flush=True)
with sync_playwright() as pw:
    for engine in ['chromium','webkit']:testar(pw,engine)
