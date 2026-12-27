const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const html = fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
function trecho(a,b) {
  const i=html.indexOf(a), j=html.indexOf(b,i+1);
  assert.ok(i>=0 && j>i,'implementação real disponível: '+a);
  return html.slice(i,j);
}
function tela() {
  const campos = new Map();
  function campo(id) {
    if(!campos.has(id))campos.set(id,{
      value:'',textContent:'',style:{},validade:'',
      setCustomValidity(v){this.validade=v},
      addEventListener(nome,fn){this[nome]=fn},
    });
    return campos.get(id);
  }
  campo('inpPao').value='brioche';
  campo('inpPreco').value='34,19';
  const context=vm.createContext({
    document:{getElementById:campo},
    tipoProdutoForm:'pao', formIngs:{carne:1,caixa:1,ovo:2},
    ingredientes:[{id:'carne',custo:4},{id:'caixa',custo:0.24},{id:'ovo',custo:0.52}],
    paes:[{id:'brioche',custo:1.2},{id:'australiano',custo:2}],
    moeda:v=>v.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}),
    souGerente:()=>true,
  });
  vm.runInContext(trecho('function tipoCadastroProduto(', 'function nomeIng(')+
    trecho('function custoIng(', 'function serializarIngs(')+
    trecho('function custoReceita(', 'function exibirAnalisePrecoProduto(')+
    trecho('function custoItem(', 'function atualizarCustoRefeicaoForm(')+
    trecho('function atualizarCustoRefeicaoForm(', 'function reservadoPao('),context);
  return {campo,context};
}
test('campo de margem existe na montagem e usa acréscimo sobre custo',()=>{
  assert.match(html,/id="inpMargemSanduiche"/);
  const {campo,context}=tela();
  assert.equal(context.atualizarPrecoMargemSanduiche(),true);
  assert.equal(campo('inpPreco').value,'34,19','preço salvo não muda sem optar pela margem');
  campo('inpMargemSanduiche').value='80';
  assert.equal(context.atualizarPrecoMargemSanduiche(),true);
  assert.equal(campo('inpPreco').value,'11,66'); // 6,48 × 1,8 = 11,664
  context.formIngs.ovo=3;
  context.atualizarCustoRefeicaoForm();
  assert.equal(campo('inpPreco').value,'12,60');
  campo('inpPao').value='australiano';
  context.atualizarPrecoMargemSanduiche();
  assert.equal(campo('inpPreco').value,'14,04');
  campo('inpMargemSanduiche').value='80,5';
  context.atualizarPrecoMargemSanduiche();
  assert.equal(campo('inpPreco').value,'14,08');
});
test('margem opcional, zero válido, inválida não altera preço e outro tipo não sofre reajuste',()=>{
  const {campo,context}=tela();
  campo('inpMargemSanduiche').value='0';
  assert.equal(context.atualizarPrecoMargemSanduiche(),true);
  assert.equal(campo('inpPreco').value,'6,48');
  campo('inpMargemSanduiche').value='-10';
  assert.equal(context.atualizarPrecoMargemSanduiche(),false);
  assert.ok(campo('inpMargemSanduiche').validade);
  assert.equal(campo('inpPreco').value,'6,48');
  campo('inpMargemSanduiche').value='80';
  context.tipoProdutoForm='proprio';
  assert.equal(context.atualizarPrecoMargemSanduiche(),true);
  assert.equal(campo('inpMargemSanduiche').value,'');
  assert.equal(campo('inpPreco').value,'6,48');
  assert.equal(campo('campoMargemSanduiche').style.display,'none');
});
test('editar preço manual cancela o cálculo e não exige margem para salvar',()=>{
  const {campo,context}=tela();
  campo('inpMargemSanduiche').value='80';
  context.atualizarPrecoMargemSanduiche();
  campo('inpPreco').value='15,99';
  context.desativarMargemSanduiche();
  assert.equal(campo('inpMargemSanduiche').value,'');
  context.formIngs.ovo=5;
  context.atualizarCustoRefeicaoForm();
  assert.equal(campo('inpPreco').value,'15,99');
  assert.equal(campo('inpMargemSanduiche').validade,'');
});
