const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { montarCarrinho, validarSaldo, calcularPreco } = require('../catalogo-pedidos-pdv.js');

const arquivo = path.join(__dirname, '../catalogo-pedidos-pdv.js');
const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const id = '13fc9cb0-dc78-43ec-8a7f-cee923d97747';
const token = '12f8fc30-12fe-43c5-a994-db311a57c16e';
const bebida = { id: 'refri', nome: 'Refrigerante', preco: 7, estoque: 12 };
const pao = { id: 'pao23', nome: 'Pão brioche', estoque: 2 };
const burger = { id: 'burger', nome: 'Artesanal', pao: pao.id, preco: 25, ingredientes: { frango: 1 } };
const ingredientes = {
  frango: { id: 'frango', nome: 'Frango', estoque: 5 },
  queijo: { id: 'queijo', nome: 'Queijo', estoque: 6, precoExtra: 2 }
};

function adaptar(banco = {}) {
  const produtos = { refri: bebida, burger, ...banco };
  return {
    buscarProduto: id => produtos[id],
    buscarIngrediente: id => ingredientes[id],
    ehRefeicao: produto => produto.tipoCadastro === 'refeicao',
    usaLoteRefeicao: produto => produto.rendimentoLote > 0,
    chaveItem: (produtoId, paoId, ings) => JSON.stringify([produtoId, paoId, ings]),
    lerItem: chave => {
      const [produtoId, paoId, ings] = JSON.parse(chave);
      const produto = produtos[produtoId];
      return produto ? { produto, paoId, pao: paoId === pao.id ? pao : null, ings } : null;
    }
  };
}

function pedido(itens) {
  return { id, referencia: 'RC-7ZQF', total: 1400, status: 'pendente', itens: itens || [
    { produtoId: bebida.id, nome: bebida.nome, quantidade: 2, preco: 700, adicionais: [] }
  ] };
}

test('pedido usa IDs reais e leva receita padrão, pão e adicionais para a chave do PDV', () => {
  const pdv = adaptar();
  const itens = [
    { produtoId: burger.id, nome: burger.nome, quantidade: 1, adicionais: [{ id: 'ing_queijo', nome: 'Queijo' }] },
    { produtoId: burger.id, nome: burger.nome, quantidade: 1, adicionais: [] }
  ];
  const carrinho = montarCarrinho(pedido(itens), pdv);
  assert.deepEqual(carrinho, {
    [JSON.stringify([burger.id, pao.id, { frango: 1, queijo: 1 }])]: 1,
    [JSON.stringify([burger.id, pao.id, { frango: 1 }])]: 1
  });
  assert.throws(() => montarCarrinho(pedido([...itens, itens[0]]), pdv), /estoque insuficiente de pão/i);
});

test('linhas iguais somam no mesmo item e o saldo é conferido em conjunto', () => {
  const pdv = adaptar();
  const unidade = { produtoId: bebida.id, nome: bebida.nome, quantidade: 2, adicionais: [] };
  assert.equal(Object.values(montarCarrinho(pedido([unidade, unidade]), pdv))[0], 4);
  assert.throws(() => montarCarrinho(pedido([unidade, { ...unidade, quantidade: 11 }]), pdv), /estoque insuficiente de refrigerante/i);
  const removido = pdv.chaveItem('removido', null, {});
  assert.throws(() => validarSaldo({ [removido]: 1 }, pdv), /saiu do cadastro/);
});

test('preço do catálogo arredonda base e cada adicional antes de multiplicar as unidades', () => {
  assert.deepEqual(calcularPreco(10.1251, [
    { precoExtra: 1.2345, qtd: 2 }, { precoExtra: 1.2345, qtd: 1 }
  ]), { base: 10.13, extra: 3.69, total: 13.82 });
  assert.deepEqual(calcularPreco(1.005, []), { base: 1.01, extra: 0, total: 1.01 });
});

class Elemento {
  constructor() {
    this.filhos = [];
    this.eventos = {};
    this.disabled = false;
    const classes = new Set();
    this.classList = {
      add: nome => classes.add(nome),
      remove: nome => classes.delete(nome),
      toggle: (nome, ativa) => ativa ? classes.add(nome) : classes.delete(nome)
    };
  }
  replaceChildren() { this.filhos = []; }
  append(...filhos) { this.filhos.push(...filhos); }
  addEventListener(evento, funcao) { this.eventos[evento] = funcao; }
  clicar() { return this.eventos.click?.(); }
  focus() {}
}

function interfacePDV(opcoes = {}) {
  let carrinho = opcoes.carrinho || {};
  let disponivel = true;
  let jaSalvo = !!opcoes.jaSalvo;
  let erroClaim = '';
  let erroComplete = false;
  let checkoutFechado = false;
  const chamadas = [], autorizacoes = [], avisos = [], elementos = new Map(), eventos = {};
  let sessao = 'token-sessao-pdv';
  const estado = new Map([['rei_chapa_catalogo_acesso_v1', 'codigo-legado']]);
  if (opcoes.atendimento) estado.set('rei_chapa_catalogo_atendimento_v1', JSON.stringify(opcoes.atendimento));
  const elemento = id => {
    if (!elementos.has(id)) elementos.set(id, new Elemento());
    return elementos.get(id);
  };
  const document = { getElementById: elemento, createElement: () => new Elemento(), addEventListener() {} };
  const window = {
    localStorage: { getItem: key => estado.get(key), setItem: (key, valor) => estado.set(key, valor), removeItem: key => estado.delete(key) },
    navigator: opcoes.semBloqueios ? {} : { locks: { request: async (_name, _opts, fn) => fn({}) } },
    confirm: () => true, addEventListener: (evento, fn) => { eventos[evento] = fn; }, setInterval() {}
  };
  const fetch = async (url, req) => {
    const corpo = JSON.parse(req.body);
    chamadas.push(corpo);
    autorizacoes.push(req.headers.Authorization);
    if (corpo.action === 'list') return { ok: true, json: async () => ({ pedidos: [opcoes.pedido || pedido()] }) };
    if (['claim','renew'].includes(corpo.action) && erroClaim) return { ok: false, status: 409, json: async () => ({ code: erroClaim, message: 'O pedido está em outro atendimento.' }) };
    if (['claim','renew'].includes(corpo.action)) return { ok: true, json: async () => ({ pedido: { ...(opcoes.pedido || pedido()), claimToken: corpo.claimToken, provaPosse: 'prova' } }) };
    if (corpo.action === 'complete' && erroComplete) return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, json: async () => ({ ok: true }) };
  };
  const contexto = { window, document, fetch, crypto: { randomUUID: () => token }, AbortController, setTimeout, clearTimeout };
  vm.runInNewContext(fs.readFileSync(arquivo, 'utf8'), contexto);
  const api = contexto.CatalogoPedidosPDV.iniciarPDV({
    ...adaptar(), ...opcoes.pdv, endpoint: 'http://127.0.0.1:48484', disponivel: () => disponivel,
    token: async () => sessao,
    checkoutEmCurso: () => false, fecharCheckout: () => { checkoutFechado = true; }, pedidoJaSalvo: () => jaSalvo,
    carrinho: () => carrinho, usarCarrinho: valor => { carrinho = valor; }, abrirCarrinho() {},
    moeda: n => `R$ ${n}`, totalCarrinho: () => 14, aviso: msg => avisos.push(msg)
  });
  return {
    api, chamadas, autorizacoes, avisos, elemento, eventos, estado,
    carrinho: () => carrinho,
    atendimento: () => JSON.parse(estado.get('rei_chapa_catalogo_atendimento_v1') || 'null'),
    outraLoja: () => { disponivel = false; api.desenhar(); },
    trocarSessao: token => { sessao = token; },
    concluirPDV: () => { jaSalvo = true; api.finalizar(id); },
    outroAtendimento: () => { erroClaim = 'PEDIDO_EM_ATENDIMENTO'; },
    falharConclusao: falhar => { erroComplete = falhar; },
    checkoutFechado: () => checkoutFechado
  };
}

const avancar = () => new Promise(resolve => setImmediate(resolve));

async function conferir(h) {
  await h.elemento('btnAtualizarPedidosCatalogo').clicar();
  const cartao = h.elemento('listaPedidosCatalogo').filhos[0];
  await cartao.filhos.at(-1).filhos[0].clicar();
}

test('a fila usa a sessão atual do PDV por requisição e deixa de usar o código local', async () => {
  const h = interfacePDV();
  assert.equal(h.estado.has('rei_chapa_catalogo_acesso_v1'), false);
  await h.elemento('btnAtualizarPedidosCatalogo').clicar();
  assert.equal(h.autorizacoes[0], 'Bearer token-sessao-pdv');
  h.trocarSessao('token-renovado');
  await h.elemento('btnAtualizarPedidosCatalogo').clicar();
  assert.equal(h.autorizacoes[1], 'Bearer token-renovado');
  h.trocarSessao('');
  await h.elemento('btnAtualizarPedidosCatalogo').clicar();
  assert.equal(h.chamadas.length, 2);
  assert.equal(h.elemento('listaPedidosCatalogo').filhos.length, 0);
  assert.match(h.elemento('statusPedidosCatalogo').textContent, /entre no pdv/i);
});

test('revisão guarda carrinho apenas no aparelho e volta para a fila sem concluir a venda', async () => {
  const h = interfacePDV();
  await conferir(h);
  assert.equal(h.api.temAtendimento(), true);
  assert.equal(Object.values(h.carrinho())[0], 2);
  assert.equal(h.atendimento().claimToken, token);
  assert.equal(Object.keys(h.api.capturarCarrinho(h.carrinho())).length, 0);
  const remoto = { outroProduto: 2 };
  assert.equal(h.api.aplicarCarrinho(remoto, h.carrinho()), h.carrinho());
  const atualizado = { ...h.carrinho(), maisUmProduto: 1 };
  h.api.atualizarCarrinho(atualizado);
  assert.deepEqual(h.atendimento().carrinho, atualizado);
  await h.api.devolver();
  assert.equal(h.api.temAtendimento(), false);
  assert.equal(h.carrinho(), remoto);
  assert.equal(h.atendimento(), null);
  assert(h.chamadas.some(chamada => chamada.action === 'release'));
  assert(!h.chamadas.some(chamada => chamada.action === 'complete'));
});

test('carrinho já usado impede abrir pedido e outra loja esconde o botão', async () => {
  const presente = { item: 1 };
  const h = interfacePDV({ carrinho: presente });
  await conferir(h);
  assert.equal(h.carrinho(), presente);
  assert.match(h.avisos[0], /carrinho atual/);
  assert(!h.chamadas.some(chamada => chamada.action === 'claim'));
  h.outraLoja();
  assert.equal(h.elemento('btnPedidosCatalogo').hidden, true);
});

test('atendimento confirma UUID no checkout e tenta concluir a fila após a confirmação da venda', async () => {
  const h = interfacePDV();
  await conferir(h);
  const checkout = await h.api.prepararCheckout();
  assert.equal(checkout.id, id);
  assert.equal(checkout.provaPosse,'prova');
  assert(h.chamadas.some(chamada => chamada.action === 'renew'));
  assert.equal(checkout.referencia, 'RC-7ZQF');
  assert.equal(h.chamadas.filter(chamada => chamada.action === 'claim').length, 1);
  assert(!h.chamadas.some(chamada => chamada.action === 'complete'));

  h.falharConclusao(true);
  h.concluirPDV();
  await avancar();
  assert.equal(h.atendimento().etapa, 'concluir');
  assert.equal(h.api.temAtendimento(), false);
  assert(h.chamadas.some(chamada => chamada.action === 'complete'));
  h.falharConclusao(false);
  h.eventos.online();
  await avancar();
  assert.equal(h.atendimento(), null);
});

test('pedido salvo antes de recarregar reconcilia fila e pedido tomado em outro aparelho não pode sair de novo', async () => {
  const salvo = interfacePDV({ jaSalvo: true, atendimento: { id, referencia: 'RC-7ZQF', claimToken: token, etapa: 'conferir' } });
  salvo.eventos.reiChapaDadosCarregados();
  await avancar();
  assert(salvo.chamadas.some(chamada => chamada.action === 'complete'));
  assert.equal(salvo.atendimento(), null);

  const h = interfacePDV();
  await conferir(h);
  h.outroAtendimento();
  await assert.rejects(h.api.prepararCheckout(), /outro atendimento/);
  assert.equal(h.api.temAtendimento(), false);
  assert.equal(h.atendimento(), null);
  assert.equal(h.checkoutFechado(), true);
  assert(!h.chamadas.some(chamada => chamada.action === 'complete'));
});

test('navegador sem Web Locks mantém o atendimento na aba atual sem duplicar token entre abas', async () => {
  const h = interfacePDV({ semBloqueios: true });
  await conferir(h);
  assert.equal(h.api.temAtendimento(), true);
  assert.equal(h.atendimento(), null);
  assert.equal((await h.api.prepararCheckout()).id, id);
  await h.api.devolver();
  assert.equal(h.api.temAtendimento(), false);
});

test('integração do PDV preserva revisão nos dois caminhos de atualização e fecha a fila no checkout salvo', () => {
  assert.match(html, /function aplicarEstadoLoja[^\r\n]+catalogoPedidosPDV\?\.aplicarCarrinho/);
  const realtime = html.slice(html.indexOf('function assinarRealtime()'), html.indexOf('function garantirPaesMinimos()'));
  assert.match(realtime, /baixarDoServidor\(\{verificarSessao,ignorarVersaoAtual:true\}\)/);
  const baixar = html.slice(html.indexOf('async function baixarDoServidor('), html.indexOf('function listaLocalPDV('));
  assert.match(baixar, /aplicarEstadoLoja\(estadoRemotoPorLoja\[lojaAtivaId\]\)/);
  assert.match(html, /function salvarEstadoLojaAtivo[^\r\n]+catalogoPedidosPDV\?\.capturarCarrinho/);
  assert.match(html, /function concluirCheckoutSalvo[^\r\n]+catalogoPedidosPDV\?\.finalizar\(pedido\.id\)/);
  assert.match(html, /const requestId=pedidoCatalogo\?\.id\|\|obterIdTentativaCheckout\(\)/);
  assert.match(html, /async function trocarLoja[^\r\n]+catalogoPedidosPDV\?\.temAtendimento/);
});

test('montagem da vitrine mantém duas receitas separadas e recusa mudança silenciosa de preço', () => {
  const padrao = { produtoId:'burger', nome:'Artesanal', quantidade:1, preco:2500, adicionais:[] };
  const extra = { id:'ing_queijo', nome:'Queijo', preco:200 };
  const personalizado = { ...padrao, adicionais:[extra,extra], montagem:{
    pao:pao.id, reducoes:[{id:'frango',nome:'Frango',quantidade:1}], receita:{queijo:2}
  }};
  const linhas = montarCarrinho(pedido([padrao,personalizado]),adaptar());
  assert.deepEqual(Object.values(linhas),[1,1]);
  assert.ok(Object.keys(linhas).some(k=>JSON.parse(k)[2].queijo===2));
  assert.throws(()=>montarCarrinho(pedido([{...personalizado,preco:2400}]),adaptar()),/preço/);
  const inicio=html.indexOf('function textosMontagemComanda(');
  const fim=html.indexOf('function imprimirViaNavegadorDirect(',inicio);
  const texto = vm.runInNewContext(html.slice(inicio,fim)+'; textosMontagemComanda');
  assert.deepEqual(Array.from(texto({ings:{queijo:2},adicionados:[{qtd:2,nome:'Queijo'}],
    removidos:[{id:'frango',qtd:1,nome:'Frango'}]})),['SEM FRANGO','+2 QUEIJO']);
});

test('fardo já enviado dá baixa em unidades e mantém formato e preço da cotação', () => {
  const pdv=adaptar();
  pdv.lerItem = chave => {
    const [produtoId, paoId, ings] = JSON.parse(chave.split('|')[0]);
    return {produto:pdv.buscarProduto(produtoId),paoId,ings};
  };
  const unitario={produtoId:'refri',quantidade:1,preco:700,adicionais:[]};
  const emFardo={...unitario,fardo:6,preco:3600};
  const carrinho=montarCarrinho(pedido([unitario,emFardo]),pdv);
  assert.equal(Object.keys(carrinho).length,2);
  const chave=Object.keys(carrinho).find(k=>k.endsWith('|fardo:6:600'));
  assert.equal(carrinho[chave],6);
  assert.throws(()=>montarCarrinho(pedido([unitario,{...emFardo,quantidade:2}]),pdv),/Estoque insuficiente/);
});

test('fila destaca a referência legada, total, status e ação principal sem trocar o identificador', async () => {
  const h = interfacePDV();
  await h.elemento('btnAtualizarPedidosCatalogo').clicar();
  const [cartao] = h.elemento('listaPedidosCatalogo').filhos;
  const [topo, itens, acoes] = cartao.filhos;
  const status = topo.filhos[2];
  assert.equal(topo.filhos[0].textContent, 'Pedido RC-7ZQF');
  assert.equal(topo.filhos[1].filhos[1].textContent, 'R$ 14');
  assert.equal(status.textContent, 'Aguardando confirmação');
  assert.equal(itens.filhos[0].filhos[0].textContent, '2×');
  assert.equal(acoes.filhos[0].className, 'btn-primario');
  assert.match(acoes.filhos[1].className, /catalogo-pedido-descartar/);
  await acoes.filhos[0].clicar();
  assert.equal(h.chamadas.find(chamada => chamada.action === 'claim').id, id);
});

test('caixa de combos anuncia a versão e bloqueia cesta alterada antes de baixar', async()=>{
  const combo={nome:'Dupla',preco:1400,quantidade:1,versao:'v1'};
  const item={produtoId:'refri',nome:'Refrigerante',quantidade:2,preco:700,adicionais:[],combo};
  const h=interfacePDV({pedido:pedido([item]),pdv:{
    versaoCombo:1,lerItem:k=>adaptar().lerItem(k.split('|combo:')[0])
  }});
  await conferir(h);
  assert.equal((await h.api.prepararCheckout()).id,id);
  const chave=Object.keys(h.carrinho())[0];
  assert.ok(chave.includes('|combo:'));
  h.carrinho()[chave]++;
  await assert.rejects(h.api.prepararCheckout(),/cesta com combo mudou/);
  assert.equal(h.chamadas.find(c=>c.action==='claim').versaoCombo,1);
  assert.equal(h.chamadas.find(c=>c.action==='renew').versaoCombo,1);
});

test('comprador do checkout fica em memória do gerente durante atendimento',async()=>{
  const comprador={nome:'João Pinto',telefone:'5511987654321'};
  const h=interfacePDV({pedido:{...pedido(),comprador},pdv:{versaoCheckout:1,gerente:()=>true}});
  await conferir(h);
  assert.equal(h.chamadas.find(c=>c.action==='claim').versaoCheckout,1);
  assert.equal(h.api.comprador().nome,comprador.nome);
  assert.doesNotMatch(JSON.stringify(h.atendimento()),/João|987654321/);
  assert.equal((await h.api.prepararCheckout()).exigeConferencia,true);
});
