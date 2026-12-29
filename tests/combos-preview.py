"""Gera prévia privada sem rede. Executar da raiz com Python 3 e Node 24."""
import re, subprocess, json
from pathlib import Path
read=lambda name:Path(name).read_text()
pdv=read('index.html')
styles=''.join(re.findall(r'<style[^>]*>.*?</style>',pdv[:pdv.index('id="modalPedidosCatalogo"')+13000],re.S))
modal=pdv[pdv.index('<div id="modalLinkCatalogo"'):pdv.index('<div id="modalPedidosCatalogo"')]
catalogo=read('cardapio/index.html').split('<body>')[1].split('</body>')[0]
catalogo=re.sub(r'\s(?:src|href)="[^"]+"','',catalogo)
edge=subprocess.check_output(['node','--input-type=module','-e',"""import {stripTypeScriptTypes} from 'node:module';
import fs from 'node:fs';
console.log(stripTypeScriptTypes(fs.readFileSync('supabase/functions/rei-catalogo-pedidos/catalogo.ts','utf8')).replace(/^export /gm,''))"""],text=True)
cliente='<style>'+read('cardapio/estilo.css')+'</style>'+catalogo+'''<script>
window.fetch=async (url,opts)=>Response.json(JSON.parse(opts.body).action==='catalog'?parent.vitrine():{configurada:false});
sendOrder.addEventListener('click',e=>{e.stopImmediatePropagation();sendOrder.textContent='Prévia sem envio'},true);
</script><script>'''+read('cardapio/app.js').replace('5537991958777','').replace('https://wa.me/','about:blank#')+'</script>'
html='''<!doctype html><meta charset=utf-8><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src 'self' about:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:">
<title>Combos · Simulação local</title>'''+styles+'''
<style>body{display:block!important;overflow:auto!important;padding:10px}iframe{width:100%;height:78vh;border:0}#painelCombos{overflow:auto}#modalLinkCatalogo{z-index:999999}</style>
<p>Simulação local · Dados fictícios · Sem envio</p>
<button class="btn-primario" id="btnMaisMenu" onclick="modalMaisMenu.hidden=false">Mais</button>
<span id="modalMaisMenu" hidden><button class="btn-fantasma" id="menuLinkCatalogo">Link do catálogo</button></span>
<button class="btn-fantasma" onclick="mostrar()">Atualizar vitrine</button>
<iframe id="cliente" title="Cardápio"></iframe>'''+modal+'<script>'+read('catalogo-config-pdv.js')+'</script><script>'+edge+'''
const produtos=['Suco de uva','Água mineral','Suco de maçã'].map((nome,i)=>({id:'p'+i,nome,preco:5+i,custo:2+i,unidade:'un',categoria:'Suco',estoque:4}));
for (const [i,p] of produtos.entries()){
 const canvas=document.createElement("canvas");canvas.width=canvas.height=180;const ctx=canvas.getContext("2d");
 ctx.fillStyle=["#31203e","#153c40","#23351e"][i];ctx.fillRect(0,0,180,180);ctx.fillStyle="#f0ce7a";ctx.font="bold 22px sans-serif";ctx.textAlign="center";ctx.fillText(["Uva","Água","Maçã"][i],90,96);
 p.imagem=p.fotoDemo=canvas.toDataURL("image/jpeg");
}
const ids=produtos.map(p=>p.id);
let combos=[{id:'kit',versao:'demo',nome:'Dupla refrescante',ativo:true,preco:1400,partes:[{id:'p0',q:2},{id:'p1',q:1}]}];
function vitrine(){
 const cat=lerCatalogo({porLoja:{l1:{produtos}}},'');
 for(const p of cat.produtos)p.publico.imagem=produtos.find(x=>x.id===p.publico.id).fotoDemo;
 return {atendimento:{estado:'aberto'},produtos:incluirCombos(cat,combos).produtos.map(x=>x.publico)};
}
function mostrar(){cliente.srcdoc=CLIENTE}
window.fetch=async (_,opts)=>{
 const {action,combo}=JSON.parse(opts.body);
 if(action==='saveCombo'){
   const novo={...validarOferta(combo),id:combo.id||String(Date.now()),versao:String(Date.now())};
   combos=combos.filter(x=>x.id!==novo.id).concat(novo);
   mostrar();
   return Response.json(novo);
 }
 return Response.json({ids,combos,disponiveis:combos.filter(c=>c.ativo).map(c=>c.id),produtos,revisao:'demo',ativo:false,url:''});
};
window.AvisoCatalogo={dias:[],consultar:async()=>({}),semana:()=>[]};
CatalogoConfigPDV.iniciar({disponivel:()=>true,token:()=>1,endpoint:'local',produtosCombo:()=>produtos});
mostrar();
</script>'''.replace('CLIENTE',json.dumps(cliente).replace('</','<\\/'))
Path('../combos.html').write_text(html)
