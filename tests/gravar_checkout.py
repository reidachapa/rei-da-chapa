"""Gera demonstração silenciosa a partir do cardápio local e conversa fictícia."""
from catalogo_mobile import browser,page_for,load,sync_playwright
from io import BytesIO
from PIL import Image,ImageDraw,ImageFont
from pathlib import Path
from subprocess import Popen,PIPE
from tempfile import TemporaryDirectory
from urllib.parse import unquote

def gravar(pw,arquivo):
    b=browser(pw,'chromium')
    p,req,errors=page_for(b,390,676)
    p.add_init_script("localStorage.setItem('rei.cienciaPrivacidade','1');localStorage.setItem('rei.tutorialPedido','2')")
    local=dict(endereco='Rua Exemplo, 10 • Centro',maps='https://www.google.com/maps/place/Teste')
    def simular(r):
        d=r.request.post_data_json
        if d['action']=='deliveryQuote':
            return r.fulfill(json=dict(configurada=True,taxaEntrega=999,retirada=local))
        if d['action']=='checkout':
            assert d['totalEsperado']==1000 and d['modalidade']=='entrega'
            return r.fulfill(json=dict(pedido=dict(referencia='DEMO',modalidade='entrega',total=1000,
              itens=[dict(nome='Suco de uva',quantidade=2,preco=500,adicionais=[])],
              subtotalItens=1000,taxaEntrega=999,totalComEntrega=1999)))
        return r.fallback()
    p.route('**/__cardapio',simular)
    load(p)
    p.add_style_tag(content='*{scroll-behavior:auto!important;transition:none!important}')
    cenas=[]
    def cena(seg,titulo,legenda,alvo=None):
        p.wait_for_timeout(130)
        img=Image.open(BytesIO(p.screenshot())).convert('RGB')
        pos=None
        if alvo:
            el=p.locator(alvo).first
            q=el.bounding_box()
            pos=(q['x']+q['width']*.68,q['y']+q['height']*.53)
            assert 0<pos[1]<676,(alvo,pos)
            el.click()
        cenas.append((seg,titulo,legenda,img,pos))
    cena(2,'REI DA CHAPA','Faça seu primeiro pedido')
    mais='[aria-label="Adicionar Suco de uva"]'
    p.locator(mais).first.evaluate("e=>e.scrollIntoView({block:'center'})")
    cena(2,'01   /   CARDÁPIO','Toque em + para escolher',mais)
    cena(1,'01   /   CARDÁPIO','Ajuste a quantidade',mais)
    cena(2,'02   /   SACOLA','Abra seu pedido','#mobileCart')
    p.locator('#sendOrder').evaluate("e=>e.scrollIntoView({block:'center'})")
    cena(2,'02   /   SACOLA','Confira e toque em Enviar pedido','#sendOrder')
    cena(2,'03   /   SEUS DADOS','Escolha como deseja receber','[value=retirada]')
    p.fill('#buyerName','Bia Exemplo')
    p.fill('#buyerPhone','(11) 90000-0000')
    cena(3,'RETIRADA   /   SEM TAXA','Veja o endereço da loja e o mapa')
    p.evaluate('checkout.scrollTop=0')
    cena(2,'OU   /   ENTREGA','Para receber em casa, toque aqui','#deliveryMode')
    p.fill('#destination','Rua Modelo, 20 • Centro')
    p.fill('#recipient','Leo Exemplo')
    p.evaluate('checkout.scrollTop=0')
    cena(3,'ENTREGA   /   ENDEREÇO','Outra pessoa recebe? Informe o nome')
    p.evaluate('checkout.scrollTop=checkout.scrollHeight')
    cena(3,'04   /   TOTAL','Confira a taxa e continue','#confirmCheckout')
    p.wait_for_selector('#receiptWhatsapp')
    msg=unquote(p.get_attribute('#receiptWhatsapp','href').split('?text=')[1])
    assert '19,99' in msg and not errors
    p.set_content("""<meta name="viewport" content="width=device-width,initial-scale=1"><style>
      *{box-sizing:border-box}body{margin:0;font:16px system-ui;background:#0a1715;color:white}
      header{padding:22px 18px;background:#14362d;font-weight:bold;font-size:21px}
      small{font-size:13px;color:#97e0b1;display:block;margin-top:4px}
      article{font:16px/1.36 system-ui;white-space:pre-wrap;padding:14px;border-radius:18px;margin:14px;background:#233531}
      footer{display:flex;align-items:center;position:fixed;bottom:16px;right:16px;gap:14px;color:#83edaa;font-weight:bold}
      button{border:0;border-radius:60px;background:#34df79;color:#062718;width:62px;height:62px;font-size:34px}
      </style><header>Rei da Chapa<small>WhatsApp • demonstração fictícia</small></header>
      <article></article><footer>Enviar <button>➤</button></footer>""")
    p.locator('article').evaluate('(e,m)=>e.textContent=m',msg)
    assert p.locator('article').bounding_box()['height']<480
    cena(3,'05   /   WHATSAPP SIMULADO','Confira a mensagem pronta')
    cena(2,'ENVIO MANUAL','Toque em Enviar no WhatsApp','button')
    p.evaluate("""()=>{document.querySelector('article').style.background='#145038';
      document.querySelector('footer').textContent='Mensagem enviada • simulação ✓'}""")
    cena(3,'PEDIDO EM ANÁLISE','Aguarde a confirmação da loja')
    b.close()
    duracao=sum(c[0] for c in cenas)
    assert duracao==30
    def fonte(n):return ImageFont.truetype('/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf',n)
    fmt=['ffmpeg','-loglevel','error','-y','-f','rawvideo','-pix_fmt','rgb24','-s','390x780','-r','15','-i','-','-an','-c:v','libx264','-threads','2','-crf','21','-pix_fmt','yuv420p','-movflags','+faststart',str(arquivo)]
    with Popen(fmt,stdin=PIPE) as proc:
        quadro=0
        for seg,titulo,legenda,img,pos in cenas:
            capa=Image.new('RGB',(390,780),'#0b2116')
            capa.paste(img,(0,104))
            d=ImageDraw.Draw(capa)
            d.text((16,16),titulo,font=fonte(14),fill='#f0ce7a')
            tamanho=21
            while d.textlength(legenda,font=fonte(tamanho))>360:tamanho-=1
            d.text((16,48),legenda,font=fonte(tamanho),fill='#f8f1db')
            for i in range(seg*15):
                frame=capa.copy()
                d=ImageDraw.Draw(frame,'RGBA')
                quadro+=1
                d.rectangle((0,98,390*quadro/450,103),fill='#83edaa')
                if pos and i>=seg*15-12:
                    x,y=pos
                    y+=104
                    raio=12+(i-seg*15+12)*1.6
                    d.ellipse((x-raio,y-raio,x+raio,y+raio),fill='#ebc66e55',outline='#f0ce7a',width=3)
                    d.ellipse((x-6,y-6,x+6,y+6),fill='white',outline='#06150d')
                proc.stdin.write(frame.tobytes())
        proc.stdin.close()
        assert proc.wait()==0

if __name__=='__main__':
    with TemporaryDirectory() as tmp,sync_playwright() as pw:
        destino=Path(tmp)/'tutorial.mp4'
        gravar(pw,destino)
        Path('cardapio/tutorial.mp4').write_bytes(destino.read_bytes())
