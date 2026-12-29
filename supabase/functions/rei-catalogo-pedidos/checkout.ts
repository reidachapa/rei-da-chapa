import { Falha, objeto } from './catalogo.ts';

function invalido(campo:string):never{
  throw new Falha('Confira '+campo+'.',400,'DADOS_INVALIDOS');
}
function texto(valor:unknown,campo:string,max:number){
  if(typeof valor!=='string'||/[\p{Cc}\p{Cf}<>]/u.test(valor)) invalido(campo);
  const v=valor.normalize('NFC').trim().replace(/\s+/g,' ');
  if(v.length<2||v.length>max) invalido(campo);
  return v;
}
function nome(valor:unknown){
  const v=texto(valor,'o nome',70);
  const simples=v.normalize('NFD').replace(/\p{M}/gu,'').toLowerCase();
  if(!/^[\p{L}][\p{L}\p{M} .’'-]*$/u.test(v)||/\b(idiota|imbecil|otario|babaca|filho da puta)\b/.test(simples)) invalido('o nome');
  return v;
}
export function telefoneBR(valor:unknown){
  if(typeof valor!=='string'||!/^\+?[0-9 ().-]{10,24}$/.test(valor)) invalido('o telefone com DDD');
  let d=valor.replace(/\D/g,'');
  if(d.length>11&&d.startsWith('55')) d=d.slice(2);
  if(!/^[1-9][1-9](?:9\d{8}|[2-5]\d{7})$/.test(d)||/^(\d)\1+$/.test(d)) invalido('o telefone com DDD');
  return '55'+d;
}
export function contatoCheckout(valor:unknown,modo:unknown){
  const c=objeto(valor);
  if(modo!=='entrega'&&modo!=='retirada') invalido('a modalidade');
  if(Object.keys(c).some(k=>!['nome','telefone','endereco','recebedor'].includes(k))) invalido('os dados');
  const comprador={nome:nome(c.nome),telefone:telefoneBR(c.telefone)};
  if(modo==='retirada'){
    if('endereco' in c||'recebedor' in c) invalido('a retirada');
    return comprador;
  }
  const endereco=texto(c.endereco,'o endereço',200);
  if(endereco.length<5||!/[\p{L}]/u.test(endereco)) invalido('o endereço');
  return {...comprador,endereco,...(c.recebedor===undefined?{}:{recebedor:nome(c.recebedor)})};
}
export function localRetirada(valor:unknown){
  const c=objeto(valor);
  const endereco=texto(c.endereco,'o endereço da loja',180);
  const maps=texto(c.maps,'o link do Google Maps',450);
  if(!/^https:\/\/(?:(?:www\.)?google\.com(?:\.br)?\/maps\/|maps\.app\.goo\.gl\/)[^\s\\]+$/i.test(maps)) invalido('o link do Google Maps');
  return {endereco,maps};
}
