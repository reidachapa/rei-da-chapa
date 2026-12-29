from catalogo_mobile import browser, page_for, load, sync_playwright, test_recebimento
from urllib.parse import unquote

def fluxo(b, modo):
    p, req, errors = page_for(b, 320, 568)
    p.add_init_script("window.open=()=>null")
    chamadas=[]
    local=dict(endereco="Rua da Loja 1", maps="https://www.google.com/maps/place/Teste")
    def rota(r):
        if r.request.method!='POST': return r.fallback()
        d=r.request.post_data_json
        if d['action']=='recoverCheckout': return r.fulfill(json=dict(estado='ausente'))
        if d['action']=='deliveryQuote':
            return r.fulfill(json=dict(configurada=True,taxaEntrega=1499 if chamadas else 999,retirada=local))
        if d['action']!='checkout': return r.fallback()
        chamadas.append(d)
        if modo=='entrega' and len(chamadas)==1:
            return r.fulfill(status=409,json=dict(code='TARIFA_ALTERADA',message='Mudou'))
        if modo=='retirada' and len(chamadas)==1: return r.abort()
        taxa=d['taxaEntregaEsperada']
        return r.fulfill(json=dict(pedido=dict(referencia='TESTE',modalidade=modo,total=3000,
            itens=[dict(nome='Suco',quantidade=6,preco=500,adicionais=[])],
            subtotalItens=3000,taxaEntrega=taxa,totalComEntrega=3000+taxa,retirada=local)))
    p.route('**/__cardapio',rota)
    load(p)
    p.click('#entendiPrivacidade')
    p.click('#pularTutorial')
    for _ in range(6): p.locator('[aria-label="Adicionar Suco de uva"]').first.click()
    p.click('#mobileCart')
    p.click('#sendOrder')
    assert not chamadas and p.is_disabled('#confirmCheckout')
    p.fill('#buyerName','João Pinto')
    p.fill('#buyerPhone','11987654321')
    p.check('[name=orderMode][value=entrega]')
    p.fill('#destination','Rua Exemplo 100')
    p.fill('#recipient','Ana')
    assert p.evaluate('checkout.scrollWidth<=checkout.clientWidth')
    if modo=='entrega':
        assert '39,99' in p.inner_text('#orderTotal')
        p.click('#confirmCheckout')
        p.wait_for_function("checkoutFeedback.textContent.includes('44,99')")
        assert len(chamadas)==1 and chamadas[0]['taxaEntregaEsperada']==999
    else:
        p.check('[name=orderMode][value=retirada]')
        assert p.is_hidden('#destination') and p.get_attribute('#pickupMaps','href')==local['maps']
    p.click('#confirmCheckout')
    if modo=='retirada':
        p.wait_for_function("checkoutFeedback.textContent.includes('Resposta não recebida')")
        assert all(p.is_disabled(x) for x in ['#buyerName','#buyerPhone','#deliveryMode','#cancelCheckout'])
        p.keyboard.press('Escape')
        assert p.is_visible('#checkout')
        p.click('#confirmCheckout')
        assert chamadas[0]==chamadas[1]
    p.wait_for_selector('#receiptWhatsapp')
    msg=unquote(p.get_attribute('#receiptWhatsapp','href'))
    assert '30,00' in msg and 'João Pinto' in msg and not errors, (msg,errors)
    if modo=='entrega':
        assert '44,99' in msg and '14,99' in msg and 'Ana' in msg and len(chamadas)==2
    else:
        assert 'Rua da Loja' in msg and 'Ana' not in msg and '0,00' in msg
        assert set(chamadas[0]['contato'])=={'nome','telefone'}
    p.close()
    print(modo,'OK',flush=True)

if __name__=='__main__':
    with sync_playwright() as pw:
        for engine in ['chromium','webkit']:
            test_recebimento(pw,engine)
            b=browser(pw,engine)
            for modo in ['entrega','retirada']: fluxo(b,modo)
            b.close()
