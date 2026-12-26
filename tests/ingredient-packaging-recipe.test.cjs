const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const html = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');

function trecho(inicio, fim) {
  const a = html.indexOf(inicio), b = html.indexOf(fim, a + 1);
  assert.ok(a >= 0 && b > a);
  return html.slice(a, b);
}
function tela() {
  const cont = { children: [], set innerHTML(v) { this.children = []; }, appendChild(el) { this.children.push(el); } };
  const document = {
    createElement() {
      const botoes = {};
      return {
        querySelector(s) {
          if (!s.includes('data-acao')) return null;
          return botoes[s] ||= { addEventListener(_, f) { this.click = f; } };
        },
      };
    },
    getElementById() { return { style: { display: 'none' } }; },
  };
  const ingredientes = [
    { id: 'carne1', nome: 'Carne', categoria: 'carne', custo: 4, estoque: 10 },
    { id: 'caixa1', nome: 'Hamburgueira', categoria: 'c_embalagem', custo: 0.24, estoque: 5 },
    { id: 'saco1', nome: 'Saquinho', categoria: 'c_embalagem', custo: 0.01, estoque: 20 },
  ];
  const context=vm.createContext({
    document, ingredientes, paes: [{ id: 'pao1', custo: 1 }],
    formIngs: { carne1: 1 }, tipoProdutoForm: 'pao',
    CATEGORIA_EMOJI: { carne: '🍖', c_embalagem: '📦' },
    CATEGORIA_LABEL: { carne: 'Carnes', c_embalagem: 'Embalagem' },
    $: () => cont, esc: String, unidadeIngredienteEstoqueLabel: () => 'un',
    unidadeIngredienteMedida: () => '', qtdIngredienteParaExibicao: n => n,
    formatarQtdEstoque: String, formatarQtdMedida: String, moeda: n => Number(n).toFixed(2),
    souGerente: () => true, atualizarCustoRefeicaoForm() {}, exibirAnalisePrecoProduto() {},
  });
  vm.runInContext(trecho('function tipoCadastroProduto(', 'function nomeIng(') +
    trecho('function custoIng(', 'function serializarIngs(') +
    trecho('function custoReceita(', 'function exibirAnalisePrecoProduto(') +
    trecho('function custoItem(', 'function atualizarCustoRefeicaoForm(') +
    trecho('function renderGridIngredientesProduto(', 'function iniciarEdicao('), context);
  return { cont, context };
}
test('receita permite escolher embalagem cadastrada e soma o custo sem mudar preço', () => {
  const { cont, context } = tela();
  context.renderGridIngredientesProduto();
  assert.ok(cont.children.some(el => el.textContent === '📦 Embalagem'));
  const caixa = cont.children.find(el => el.innerHTML?.includes('Hamburgueira'));
  assert.ok(caixa);
  caixa.querySelector('[data-acao="mais"]').click();
  const saco = cont.children.find(el => el.innerHTML?.includes('Saquinho'));
  assert.ok(saco);
  saco.querySelector('[data-acao="mais"]').click();
  assert.equal(context.formIngs.caixa1, 1);
  assert.equal(context.formIngs.saco1, 1);
  const produto = { pao: 'pao1', preco: 12, ingredientes: { carne1: 1 } };
  assert.equal(context.custoReceita(produto, context.formIngs, 'pao1'), 5.25);
  assert.equal(produto.preco, 12);
  assert.deepEqual(produto.ingredientes, { carne1: 1 });
});
test('embalagens de receita contam no estoque e montagem, mas cliente não pode retirar nem adicionar', async () => {
  const { lerCatalogo, lerItens, cotar } = await import('../supabase/functions/rei-catalogo-pedidos/catalogo.ts');
  const dados = {
    porLoja: { l1: {
      produtos: [{ id: 'burger', nome: 'Hambúrguer', categoria: 'Hambúrguer', preco: 12, pao: 'pao1', ingredientes: { carne1: 1, caixa1: 1, saco1: 1 } }],
      paes: [{ id: 'pao1', estoque: 10 }],
      ingredientes: [
        { id: 'carne1', nome: 'Carne', categoria: 'carne', estoque: 10, precoExtra: 2 },
        { id: 'caixa1', nome: 'Hamburgueira', categoria: 'c_embalagem', estoque: 2, precoExtra: 1 },
        { id: 'saco1', nome: 'Saquinho', categoria: 'c_embalagem', estoque: 10 },
      ],
    } },
  };
  const c = lerCatalogo(dados, 'https://example.supabase.co');
  assert.deepEqual(c.produtos[0].publico.receita, [{ id:'carne1', nome:'Carne', quantidade:1 }]);
  assert.equal(c.produtos[0].publico.quantidadeDisponivel, 2);
  assert.ok(!c.produtos[0].publico.adicionais.some(a => a.id === 'ing_caixa1' || a.id === 'ing_saco1'));
  const cotacao = cotar(c, lerItens([{ produtoId:'burger', quantidade:2, adicionais:[], reducoes:{} }]), 2400);
  assert.equal(cotacao.total, 2400);
  assert.deepEqual(cotacao.consumo, {'ing:carne1':2, 'ing:caixa1':2, 'ing:saco1':2, 'pao:pao1':2});
  assert.deepEqual(cotacao.itens[0].montagem.receita, { carne1:1, caixa1:1, saco1:1 });
  assert.throws(() => cotar(c, lerItens([{produtoId:'burger', quantidade:1, adicionais:[], reducoes:{caixa1:1}}]), 1200), {code:'CATALOGO_ALTERADO'});
  assert.throws(() => cotar(c, lerItens([{produtoId:'burger', quantidade:3, adicionais:[], reducoes:{}}]), 3600), {code:'ESTOQUE_ALTERADO'});
});
