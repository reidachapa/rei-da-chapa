const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');
const inicioRender = html.indexOf('function renderVendas(preservarCategorias)');
const fimRender = html.indexOf('\nfunction abrirPersonalizar(', inicioRender);
assert(inicioRender >= 0 && fimRender > inicioRender);
const utilitarios = html.slice(html.indexOf('const moedaSimple='), html.indexOf('function unidadeCanonicaMedida('));
const linhas = html.split('\n');
const esc = linhas.find(linha => linha.startsWith('const esc='));
const formatarQtdMedida = linhas.find(linha => linha.startsWith('function formatarQtdMedida('));

function renderizar({ produtos, ingredientes = [], busca = '' }) {
  const cards = [];
  const lista = {
    innerHTML: '',
    appendChild(card) { cards.push(card); },
    querySelectorAll() { return cards; },
  };
  const grid = {
    classList: { remove() {} },
    querySelector(selector) { return selector === '#gridProdutosCat' ? lista : null; },
    querySelectorAll() { return []; },
  };
  const deps = {
    produtos, ingredientes, window: {},
    $(selector) { return selector === '#gridProdutos' ? grid : selector === '#busca' ? { value: busca } : lista; },
    document: { createElement() { return { addEventListener() {}, querySelector() { return null; } }; } },
  };
  const executar = new Function('deps', `
    const { produtos, ingredientes, window, $, document } = deps;
    const ehRefeicao = () => false;
    const reservadoProprio = () => 0;
    const ingredientesEsgotados = () => [];
    const getIng = id => ingredientes.find(ingrediente => ingrediente.id === id);
    const textoSaldoIngrediente = ingrediente => ingrediente.estoque + ' un';
    ${utilitarios}
    ${esc}
    ${formatarQtdMedida}
    ${html.slice(inicioRender, fimRender)}
    renderVendas();
  `);
  executar(deps);
  return cards;
}

test('mostra a marca preenchida abaixo do nome no PDV e preserva a busca e o saldo do produto', () => {
  const produtos = [
    { id: 'molho', nome: 'Molho', marca: '  Ervas & Limão  ', preco: 4.5, estoque: 4, categoria: 'Produtos' },
    { id: 'alface', nome: 'Alface', preco: 2, estoque: 1, categoria: 'Produtos' },
  ];
  const [card, ...outros] = renderizar({ produtos, busca: 'molho' });
  assert.deepEqual(outros, []);
  assert.match(card.innerHTML, /<div class="card-nome">Molho<\/div><small class="card-marca">.*Ervas &amp; Limão/);
  assert.match(card.innerHTML, /4 em estoque/);
  assert.match(card.innerHTML, /4,50/);
});

test('mantém produtos legados e campos em branco sem etiqueta', () => {
  const produtos = [
    { id: 'legado', nome: 'Legado', preco: 2, estoque: 0, categoria: 'Produtos' },
    { id: 'vazio', nome: 'Vazio', marca: '  ', preco: 2, estoque: 0, categoria: 'Produtos' },
  ];
  const cards = renderizar({ produtos });
  assert.equal(cards.length, 2);
  for (const card of cards) {
    assert.doesNotMatch(card.innerHTML, /card-marca/);
    assert.equal(card.disabled, true);
  }
});

test('usa a marca do ingrediente uma vez no seu card temporário do PDV', () => {
  const produtos = [{ id: 'ing_alface', nome: 'Alface', preco: 2, estoque: 3, isIng: true, categoria: 'Ingredientes' }];
  const ingredientes = [{ id: 'alface', marca: 'Crespa', estoque: 3 }];
  const [card] = renderizar({ produtos, ingredientes });
  assert.equal(card.innerHTML.match(/Crespa/g)?.length, 1);
  assert.match(card.innerHTML, /<div class="card-nome">Alface<\/div><small class="card-marca">/);
  assert.match(card.innerHTML, /3 un/);
});
