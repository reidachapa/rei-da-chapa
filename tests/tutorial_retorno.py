from catalogo_mobile import browser,page_for,load,sync_playwright
with sync_playwright() as pw:
    for engine,width in [('chromium',390),('webkit',320)]:
        b=browser(pw,engine)
        p,req,errors=page_for(b,width,640)
        p.add_init_script("""if(!localStorage.getItem('rei.cienciaPrivacidade')){
          localStorage.setItem('rei.cienciaPrivacidade','1');
          localStorage.setItem('rei.tutorialPedido','1');
        }""")
        load(p)
        assert p.is_visible('#tutorial') and not p.is_visible('#barraPrivacidade')
        p.click('#pularTutorial')
        p.reload()
        p.wait_for_selector('#menuItems > *')
        assert not p.is_visible('#tutorial') and not p.is_visible('#barraPrivacidade') and 'vídeo' not in req
        p.click('#reverTutorial')
        p.route('**/tutorial.mp4*',lambda r:r.abort())
        p.click('#verTutorial')
        p.wait_for_selector('#erroTutorial',timeout=12000)
        assert p.is_visible('#passosTutorial') and p.is_visible('#pularTutorial')
        assert p.evaluate("localStorage.getItem('rei.cienciaPrivacidade')==='1' && localStorage.getItem('rei.tutorialPedido')==='2'")
        p.click('#pularTutorial')
        p.unroute('**/tutorial.mp4*')
        pendentes=[]
        p.route('**/tutorial.mp4*',lambda r:pendentes.append(r))
        p.click('#reverTutorial')
        p.click('#verTutorial')
        p.wait_for_selector('#erroTutorial',timeout=12000)
        assert p.is_visible('#passosTutorial') and not errors,errors
        for rota in pendentes: rota.abort()
        p.wait_for_timeout(150)
        print(engine,width,'perfil v1, pular, rever, erro e lentidão OK',flush=True)
        b.close()
