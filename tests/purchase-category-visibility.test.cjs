const assert = require('node:assert/strict');
const fs = require('node:fs');

const html = fs.readFileSync('index.html', 'utf8');
const start = html.indexOf('function abrirGerenciadorCategorias(selId, tipo, aoCriar){');
const end = html.indexOf('\nfunction instalarBotao(selId, tipo){', start);
assert(start >= 0 && end > start, 'o gerenciador de categorias existe');

let modal = null;
const categorias = [
  { value: 'insumo', textContent: '📦 Insumos / Compras', disabled: true },
  { value: 'c_supermercados', textContent: '🏬 Supermercados', disabled: false },
];
const select = { options: categorias, querySelector: () => null };
const document = {
  body: { appendChild(element) { modal = element; } },
  createElement() {
    return {
      classList: { add() {} },
      querySelectorAll() { return []; },
      addEventListener() {},
      innerHTML: '',
    };
  },
  getElementById(id) {
    if (id === 'despCategoria') return select;
    if (id === 'modalGerenciadorCats') return modal;
    return null;
  },
};
const stored = { rei_chapa_hide_desp: JSON.stringify(['insumo']) };
const localStorage = {
  getItem(key) { return stored[key] ?? null; },
  setItem(key, value) { stored[key] = value; },
};
const abrir = new Function(
  'document', 'window', 'confirm', 'toast', 'esc', 'sincronizarCategoriasFinanceiras', 'popularCategoriasDespesaAvulsa', 'atualizarCampoCategoriaFinanceira', 'compararCategoriasCadastro',
  html.slice(start, end) + '\nreturn abrirGerenciadorCategorias;'
)(document, { __appMemoryStorage: localStorage }, () => false, () => {}, (value) => String(value), () => {}, () => {}, () => {}, (a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));

abrir('despCategoria', 'desp');
assert.match(modal.innerHTML, /Supermercados/, 'categorias ativas continuam gerenciáveis');
assert.doesNotMatch(modal.innerHTML, /Insumos \/ Compras/, 'categoria excluída não volta à lista do gerenciador');
assert.deepStrictEqual(JSON.parse(stored.rei_chapa_hide_desp), ['insumo'], 'a exclusão continua salva');
assert(categorias.some((item) => item.value === 'insumo'), 'a opção antiga continua disponível para preservar registros existentes');

const inicioCategoriasItem = html.lastIndexOf('function getCatsParaItem()');
const fimCategoriasItem = html.indexOf('function buscarCatalogoCompra(', inicioCategoriasItem);
const inicioComparadores = html.indexOf('function normalizarNomeCadastro(');
const fimComparadores = html.indexOf('function ordenarCategoriasCadastro(', inicioComparadores);
assert(inicioCategoriasItem >= 0 && fimCategoriasItem > inicioCategoriasItem);
assert(inicioComparadores >= 0 && fimComparadores > inicioComparadores);
const listarCategorias = new Function(
  'document', 'window', 'produtos',
  html.slice(inicioComparadores, fimComparadores)
    + html.slice(inicioCategoriasItem, fimCategoriasItem)
    + '\nreturn {produtos:getCatsParaItem(),ingredientes:getCatsIngredienteCompra()};'
);
const porItem = listarCategorias(
  { getElementById: () => ({ options: [
    { value: 'molhos', textContent: '🍅 Molhos' },
    { value: 'carnes', textContent: '🥩 Carnes' },
    { value: 'alface', textContent: '🥬 Alface' },
    { value: 'oculta', textContent: 'Oculta', disabled: true },
  ] }) },
  { __appMemoryStorage: { getItem: key => key.includes('ocultas') ? '["Antiga"]' : '["Refrigerante","Cervejas","Conhaque"]' } },
  [{ categoria: 'Antiga' }]
);
assert.deepEqual(porItem.produtos.filter(c => ['Refrigerante','Cervejas','Conhaque'].includes(c.v)).map(c => c.v), ['Cervejas','Conhaque','Refrigerante']);
assert(!porItem.produtos.some(c => c.v === 'Antiga'));
assert.deepEqual(porItem.ingredientes.map(c => c.v), ['alface','carnes','molhos']);

console.log('Purchase category visibility scenarios passed.');

