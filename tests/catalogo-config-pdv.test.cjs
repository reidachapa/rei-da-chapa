const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const codigo = fs.readFileSync(path.join(__dirname, '../catalogo-config-pdv.js'), 'utf8');
const sessaoPDV = 'sessao-ficticia-gerente-pdv';
const url = 'https://loja.example/cardapio/';
const chaveAntiga = 'rei_chapa_catalogo_gerente_v1';
const produtos = [
  { id: 'hamburguer', nome: 'Hambúrguer', categoria: 'Lanches' },
  { id: 'acai', nome: 'Açaí', categoria: 'Sobremesas' },
  { id: 'coca', nome: 'Coca-Cola', categoria: 'Refrigerantes' },
];

function interfaceGerente({ configuracao = { ativo: false, url }, falharCopia = false, gerente = true, selecao = { ids: [], revisao: '1', produtos } } = {}) {
  const itens = new Map();
  const local = new Map([[chaveAntiga, 'codigo-gerente-legado'], ['rei_chapa_catalogo_acesso_v1', 'codigo-atendente-legado']]);
  const chamadas = [], copias = [];
  let sessao = sessaoPDV;
  function criarElemento() {
    const classes = new Set(), eventos = new Map(), atributos = new Map();
    return {
      value: '', dataset: {}, style: {}, filhos: [],
      classList: { add: nome => classes.add(nome), remove: nome => classes.delete(nome), contains: nome => classes.has(nome) },
      addEventListener: (nome, fn) => eventos.set(nome, fn),
      click() { if (!this.disabled) return eventos.get('click')?.({ target: this }); },
      disparar(nome, evento = {}) { return eventos.get(nome)?.({ target: this, ...evento }); },
      append(...filhos) { this.filhos.push(...filhos); },
      replaceChildren(...filhos) { this.filhos = filhos; },
      setAttribute(nome, valor) { atributos.set(nome, valor); },
      getAttribute(nome) { return atributos.get(nome); },
      removeAttribute(nome) { delete this[nome]; },
      focus() { this.focado = true; }, select() { this.selecionado = true; },
    };
  }
  const elemento = id => {
    if (!itens.has(id)) itens.set(id, criarElemento());
    return itens.get(id);
  };
  const abas = ['Link', 'Horarios', 'Produtos'].map(nome => {
    const aba = elemento('aba' + nome + 'Catalogo');
    aba.setAttribute('aria-controls', 'painel' + nome + 'Catalogo');
    return aba;
  });
  elemento('modalLinkCatalogo').querySelectorAll = () => abas;
  let abriuMotoboy = false;
  const window = {
    abrirModalMotoboy() { abriuMotoboy = true; },
    localStorage: { getItem: key => local.get(key), setItem: (key, v) => local.set(key, v), removeItem: key => local.delete(key) },
    setTimeout, clearTimeout,
    fetch: async (_url, requisicao) => {
      const corpo = JSON.parse(requisicao.body);
      const acesso = requisicao.headers.Authorization;
      chamadas.push({ corpo, acesso });
      if (![sessaoPDV, 'sessao-renovada'].some(token => acesso === `Bearer ${token}`)) return { ok: false, status: 401, json: async () => ({}) };
      if (corpo.action === 'setSelection') {
        if (corpo.revisao !== selecao.revisao) return { ok: false, status: 409, json: async () => ({}) };
        selecao = { ...selecao, ids: corpo.ids, revisao: String(Number(selecao.revisao) + 1) };
      }
      if (['selection', 'setSelection'].includes(corpo.action)) return { ok: true, json: async () => ({ ...selecao }) };
      if (corpo.action === 'setActive') configuracao = { ...configuracao, ativo: corpo.ativo };
      return { ok: true, json: async () => ({ ...configuracao }) };
    }
  };
  vm.runInNewContext(codigo, { window, document: { getElementById: elemento, createElement: criarElemento }, AbortController, URL });
  const api = window.CatalogoConfigPDV.iniciar({ endpoint: '/teste', disponivel: () => gerente, token: async () => sessao,
    copiarTexto: async link => { copias.push(link); return !falharCopia; } });
  const [campoBusca, rolagem, rodape] = elemento('listaSelecaoCatalogo').filhos;
  const [lista] = rolagem.filhos;
  const [contador, mensagem, acoes] = rodape.filhos;
  const busca = campoBusca.filhos[0].filhos[0];
  const [salvar, recarregar] = acoes.filhos;
  return {
    motoboy: () => abriuMotoboy, elemento, abas, chamadas, copias, local, lista, contador, mensagem, salvar, recarregar, categorias: campoBusca.filhos[1],
    mudarPapel: novo => { gerente = novo; api.desenhar(); },
    trocarSessao: token => { sessao = token; },
    mudarRemoto: (ids, revisao) => { selecao = { ...selecao, ids, revisao }; },
    entrar: () => elemento('menuLinkCatalogo').click(),
    buscar: termo => { busca.value = termo; busca.disparar('input'); },
    campo(id) { return lista.filhos.find(rotulo => rotulo.filhos[0]?.value === id)?.filhos[0]; },
    marcar(id, marcado) { const campo = this.campo(id); campo.checked = marcado; campo.disparar('change'); },
  };
}

test('categorias em ordem alfabética filtram a lista e preservam marcações em outras categorias', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  const botoes = ui.categorias.filhos;
  assert.deepEqual(Array.from(botoes, botao => botao.textContent), ['Marcados', 'Tudo', 'Lanches', 'Refrigerantes', 'Sobremesas']);
  botoes[2].click();
  assert.ok(ui.campo('hamburguer'));
  assert.equal(ui.campo('coca'), undefined);
  ui.marcar('hamburguer', true);
  botoes[3].click();
  ui.marcar('coca', true);
  botoes[0].click();
  assert.equal(ui.campo('hamburguer').checked, true);
  assert.equal(ui.campo('coca').checked, true);
});

test('link segue ordem alfabética em Mais e depende do papel gerente da loja', () => {
  assert.match(html, /id="tabIngredientes"[\s\S]*?id="menuLinkCatalogo"[\s\S]*?id="menuMotoboy"/);
  assert.match(html, /window\.catalogoConfigPDV=window\.CatalogoConfigPDV\?\.iniciar\(\{[^}]+lojaAtivaId==='l1'&&souGerente\(\)/);
  const ui = interfaceGerente({ gerente: false });
  assert.equal(ui.elemento('menuLinkCatalogo').hidden, true);
  ui.elemento('menuLinkCatalogo').click();
  assert.equal(ui.elemento('modalLinkCatalogo').classList.contains('aberto'), false);
  assert.equal(ui.chamadas.length, 0);
});

test('ativar, pausar e copiar confirma situação no servidor com a sessão atual do PDV', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  assert.equal(ui.elemento('statusLinkCatalogo').textContent, 'Catálogo pausado');
  assert.equal(ui.elemento('abrirVitrineCatalogo').href, url);
  assert.equal(ui.elemento('inpLinkCatalogo').value, url);
  assert.equal(ui.local.has(chaveAntiga), false);
  assert.equal(ui.local.get('rei_chapa_catalogo_acesso_v1'), 'codigo-atendente-legado');
  assert.equal(ui.chamadas.find(c => c.corpo.action === 'settings').acesso, `Bearer ${sessaoPDV}`);
  ui.trocarSessao('sessao-renovada');
  await ui.elemento('btnAlternarLinkCatalogo').click();
  assert.equal(ui.elemento('statusLinkCatalogo').textContent, 'Catálogo ativo');
  await ui.elemento('btnCopiarLinkCatalogo').click();
  assert.deepEqual(ui.copias, [url]);
  await ui.elemento('btnAlternarLinkCatalogo').click();
  assert.equal(ui.elemento('statusLinkCatalogo').textContent, 'Catálogo pausado');
  assert.match(ui.elemento('mensagemLinkCatalogo').textContent, /pedidos já recebidos continuam na fila/);
  assert.deepEqual(ui.chamadas.filter(c => c.corpo.action !== 'selection').map(c => c.corpo), [
    { action: 'deliveryQuote' }, { action: 'settings' }, { action: 'setActive', ativo: true }, { action: 'setActive', ativo: false }
  ]);
  assert(ui.chamadas.filter(c => c.corpo.action === 'setActive').every(c => c.acesso === 'Bearer sessao-renovada'));
  ui.mudarPapel(false);
  assert.equal(ui.elemento('modalLinkCatalogo').classList.contains('aberto'), false);
  assert.equal(ui.elemento('inpLinkCatalogo').value, '');
  assert.equal(ui.elemento('abrirVitrineCatalogo').href, undefined);
});

test('sem endereço aprovado a tela não mostra link, não copia e não tenta ativar', async () => {
  const ui = interfaceGerente({ configuracao: { ativo: false, url: null } });
  await ui.entrar();
  assert.equal(ui.elemento('campoLinkCatalogo').hidden, true);
  assert.equal(ui.elemento('btnAlternarLinkCatalogo').hidden, true);
  await ui.elemento('btnAlternarLinkCatalogo').click();
  await ui.elemento('btnCopiarLinkCatalogo').click();
  assert.equal(ui.copias.length, 0);
  assert.deepEqual(ui.chamadas.map(c => c.corpo.action), ['deliveryQuote', 'settings', 'selection']);
});

test('sessão ausente evita requisições, sessão expirada orienta voltar ao PDV e a cópia pode ser manual', async () => {
  const ui = interfaceGerente({ falharCopia: true });
  ui.trocarSessao('');
  await ui.entrar();
  assert.equal(ui.chamadas.length, 0);
  assert.match(ui.elemento('mensagemLinkCatalogo').textContent, /entre no pdv/i);
  ui.trocarSessao('sessao-expirada');
  await ui.entrar();
  assert.equal(ui.local.has(chaveAntiga), false);
  assert.match(ui.elemento('mensagemLinkCatalogo').textContent, /sessão expirou/i);
  ui.trocarSessao(sessaoPDV);
  await ui.entrar();
  await ui.elemento('btnCopiarLinkCatalogo').click();
  assert.equal(ui.elemento('inpLinkCatalogo').selecionado, true);
});

test('seleção começa vazia, busca por nome e categoria, e salva somente os produtos marcados', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  assert.equal(ui.contador.textContent, '0 produtos selecionados');
  assert.equal(ui.salvar.disabled, true);
  assert.deepEqual(ui.lista.filhos.map(rotulo => rotulo.filhos[0].value), ['acai', 'coca', 'hamburguer']);
  assert(ui.lista.filhos.every(rotulo => !rotulo.filhos[0].checked));
  ui.buscar('acai');
  assert(ui.campo('acai'));
  assert.equal(ui.campo('coca'), undefined);
  ui.marcar('acai', true);
  ui.buscar('lanches');
  ui.marcar('hamburguer', true);
  assert.equal(ui.contador.textContent, '2 produtos selecionados');
  await ui.salvar.click();
  assert.deepEqual(ui.chamadas.at(-1).corpo, { action: 'setSelection', ids: ['acai', 'hamburguer'], revisao: '1' });
  assert.equal(ui.mensagem.textContent, 'Seleção salva.');
  ui.buscar('');
  assert.equal(ui.campo('acai').checked, true);
  assert.equal(ui.campo('coca').checked, false);
  ui.marcar('acai', false);
  ui.marcar('hamburguer', false);
  await ui.salvar.click();
  assert.deepEqual(ui.chamadas.at(-1).corpo, { action: 'setSelection', ids: [], revisao: '2' });
  assert.equal(ui.contador.textContent, '0 produtos selecionados');
});

test('atualização concorrente mantém as marcações visíveis e exige recarregar a seleção atual', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  ui.marcar('hamburguer', true);
  ui.mudarRemoto(['coca'], '2');
  await ui.salvar.click();
  assert.match(ui.mensagem.textContent, /outro aparelho/);
  assert.equal(ui.campo('hamburguer').checked, true);
  assert.equal(ui.salvar.disabled, true);
  await ui.recarregar.click();
  assert.equal(ui.campo('hamburguer').checked, false);
  assert.equal(ui.campo('coca').checked, true);
  assert.equal(ui.contador.textContent, '1 produto selecionado');
});

test('Marcados acompanha as alterações locais e permite desmarcar esgotado', async () => {
  const ui = interfaceGerente({ selecao: { ids: ['acai'], revisao: '1', produtos: produtos.map(p => ({
    ...p, quantidadeDisponivel: p.id === 'acai' ? 0 : p.id === 'hamburguer' ? null : 62
  })) } });
  await ui.entrar();
  assert.match(ui.lista.filhos[0].filhos[2].textContent, /Esgotado \(0\)/);
  assert.match(ui.lista.filhos[1].filhos[2].textContent, /62 unidades disponíveis/);
  assert.match(ui.lista.filhos[2].filhos[2].textContent, /Sem controle/);
  ui.marcar('coca', true);
  ui.categorias.filhos[0].click();
  assert.equal(ui.campo('hamburguer'), undefined);
  assert.equal(ui.campo('acai').disabled, false);
  assert.equal(ui.campo('coca').checked, true);
  ui.marcar('acai', false);
  assert.equal(ui.campo('acai'), undefined);
  ui.categorias.filhos[1].click();
  assert.equal(ui.campo('acai').disabled, true);
  await ui.salvar.click();
  assert.deepEqual(ui.chamadas.at(-1).corpo.ids, ['coca']);
});

test('abas mostram um painel por vez e conservam as marcas sem chamadas extras', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  const paineis = ui.abas.map(aba => ui.elemento(aba.getAttribute('aria-controls')));
  assert.deepEqual(paineis.map(painel => painel.hidden), [false, true, true]);
  const chamadas = ui.chamadas.length;
  ui.abas[0].disparar('keydown', { key: 'End', preventDefault() {} });
  assert.deepEqual(paineis.map(painel => painel.hidden), [true, true, false]);
  assert.deepEqual(ui.abas.map(aba => aba.tabIndex), [-1, -1, 0]);
  assert.equal(ui.abas[2].focado, true);
  ui.marcar('coca', true);
  ui.abas[1].click();
  assert.deepEqual(paineis.map(painel => painel.hidden), [true, false, true]);
  ui.abas[1].disparar('keydown', { key: 'ArrowRight', preventDefault() {} });
  assert.deepEqual(paineis.map(painel => painel.hidden), [true, true, false]);
  assert.equal(ui.campo('coca').checked, true);
  assert.equal(ui.chamadas.length, chamadas);
});

test('Tudo e Marcados após salvar e recarregar mais de 103 candidatos com reposição', async () => {
  const itens = Array.from({length:130}, (_,i)=>({
    id:'p'+i, nome:'Biscoito '+i, categoria:'Biscoito / Salgadinho', quantidadeDisponivel:10
  }));
  const ui = interfaceGerente({selecao:{ids:[],revisao:'1',produtos:itens}});
  await ui.entrar();
  assert.equal(ui.lista.filhos.length,130);
  ui.buscar('biscoito 129');
  ui.marcar('p129',true);
  await ui.salvar.click();
  ui.buscar('');
  for(const saldo of [0,15]) {
    itens[129].quantidadeDisponivel=saldo;
    await ui.recarregar.click();
    ui.categorias.filhos[0].click();
    assert.equal(ui.lista.filhos.length,1);
    assert.equal(ui.campo('p129').checked,true);
    assert.match(ui.lista.filhos[0].filhos[2].textContent,saldo?/15 unidades disponíveis/:/Esgotado/);
    ui.categorias.filhos[1].click();
    assert.equal(ui.campo('p128').checked,false);
  }
  assert.equal(ui.chamadas.filter(x=>x.corpo.action==='setSelection').length,1);
});

test('gerente salva localização e abre as tarifas já existentes do Motoboy', async () => {
  const ui = interfaceGerente();
  await ui.entrar();
  const local = {endereco:'Rua Exemplo 10', maps:'https://www.google.com/maps/place/Teste'};
  ui.elemento('retiradaEndereco').value = local.endereco;
  ui.elemento('retiradaMaps').value = local.maps;
  await ui.elemento('salvarRetirada').click();
  assert.deepEqual(ui.chamadas.at(-1).corpo, {action:'setPickup', local});
  await ui.elemento('verTarifas').click();
  assert.equal(ui.motoboy(), true);
  assert.equal(ui.elemento('modalLinkCatalogo').classList.contains('aberto'), false);
});
