(function () {
  'use strict';

  const endpoint = ['localhost', '127.0.0.1'].includes(location.hostname)
    ? '/__cardapio'
    : 'https://etzbidgbyntiidtsarln.supabase.co/functions/v1/rei-catalogo-pedidos';
  const whatsapp = '5537991958777';
  const limiteSemEstoque = 100;
  const limiteLinhas = 30;
  const limiteTotalCentavos = 2_000_000;
  const limiteAdicionais = 8;
  const reais = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
  const moeda = centavos => reais.format(centavos / 100);
  const porId = id => document.getElementById(id);
  const cart = porId('cart');
  const cartItems = porId('cartItems');
  const emptyCart = porId('emptyCart');
  const dialog = porId('productDialog');
  const janelaAviso = porId('avisoPublico');
  const carrinho = new Map();
  let produtos = [];
  let categoria = '';
  let produtoAberto = null;
  const mudancas = new Map();
  let quantidadeAberta = 1; // Rascunho de produtos personalizáveis.
  let editouDireto = false;
  let fardoAberto;
  let tentativa = null;
  let preparando = false;
  let catalogoDisponivel = false;
  let estadoAtendimento;
  let avisoDaLoja;
  let estadoComAviso;
  let validadeAtendimento;
  let taxaEntrega = null;
  let modalidade = '', pontoRetirada;
  let relogioAtendimento;
  let consultaCatalogo = 0;
  let consultandoCardapio = false;
  let consultandoTarifa = false;
  let cardapioCarregado = false;
  let timerToast;

  function emSimulacao() {
    return estadoAtendimento === 'fechado' || estadoAtendimento === 'pausado';
  }

  function podeMontarSacola() {
    return catalogoDisponivel || emSimulacao();
  }

  async function atualizarTarifa() {
    const consulta = consultaCatalogo;
    consultandoTarifa = true;
    let cotacao;
    try {
      cotacao = await api('deliveryQuote');
    } catch {
      // A retirada continua disponível quando não há cotação.
    }
    if (consulta !== consultaCatalogo || !catalogoDisponivel) return;
    consultandoTarifa = false;
    pontoRetirada = cotacao?.retirada;
    taxaEntrega = cotacao?.configurada && Number.isSafeInteger(cotacao.taxaEntrega) && cotacao.taxaEntrega >= 0
      ? cotacao.taxaEntrega : null;
    preservarPosicaoNaSacola(renderizarCarrinho);
  }

  function texto(valor) {
    return typeof valor === 'string' ? valor.trim() : '';
  }

  function itemValido(item) {
    return item && (typeof item.id === 'string' || typeof item.id === 'number') &&
      String(item.id).length > 0 && texto(item.nome) && Number.isSafeInteger(item.preco) && item.preco >= 0;
  }

  function imagemPermitida(valor) {
    const url = texto(valor);
    if (/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z\d+/]+={0,2}$/i.test(url)) return url;
    if (!/^https:\/\//i.test(url)) return '';
    try {
      const imagem = new URL(url);
      return imagem.username || imagem.password ? '' : imagem.href;
    } catch {
      return '';
    }
  }

  function elemento(tag, classe, texto) {
    const item = document.createElement(tag);
    if (classe) item.className = classe;
    if (texto !== undefined) item.textContent = texto;
    return item;
  }

  function botao(classe, texto, rotulo) {
    const item = elemento('button', classe, texto);
    item.type = 'button';
    if (rotulo) item.setAttribute('aria-label', rotulo);
    return item;
  }

  function normalizar(texto) {
    return texto.toLocaleLowerCase('pt-BR').normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim();
  }

  function trocarFilhosSeMudaram(container, filhos) {
    if (container.children.length !== filhos.length || filhos.some((filho, i) => filho !== container.children[i])) {
      container.replaceChildren(...filhos);
    }
  }

  function renderizarCategorias() {
    const barra = porId('categories');
    const categorias = ['', ...new Set(produtos.map(produto => produto.categoria))];
    if (barra.children.length === categorias.length &&
        categorias.every((nome, i) => barra.children[i].dataset.category === nome)) return;
    const botoes = categorias.map(nome => {
      const opcao = botao('', nome || 'Tudo');
      opcao.dataset.category = nome;
      opcao.setAttribute('aria-pressed', String(categoria === nome));
      return opcao;
    });
    barra.replaceChildren(...botoes);
  }

  function preencherFoto(foto, produto) {
    foto.replaceChildren();
    foto.classList.remove('has-image', 'foto-proporcao-extrema');
    foto.style.removeProperty('--proporcao-foto');
    const categoria = normalizar(produto.categoria);
    const textura = /bebida|refri|cerveja|suco|agua|energetico/.test(categoria) ? 'bebidas' :
      /combo/.test(categoria) ? 'combos' :
      /porcao|porcoes|petisco/.test(categoria) ? 'porcoes' :
      /lanche|burger|sandui/.test(categoria) ? 'lanches' : 'outros';
    foto.dataset.texture = textura;
    if (produto.fotos?.length && !produto.imagem) {
      foto.classList.add('has-image');
      produto.fotos.forEach((src,i)=>{
        const img=elemento('img','product-photo-main');
        img.alt='';
        img.referrerPolicy='no-referrer';
        img.loading='lazy';
        img.style.width=100/produto.fotos.length+'%';
        img.style.left=100*i/produto.fotos.length+'%';
        img.src=src;
        foto.append(img);
      });
      return;
    }
    if (!produto.imagem) return;
    const imagem = elemento('img', 'product-photo-main');
    imagem.alt = '';
    imagem.loading = 'lazy';
    imagem.referrerPolicy = 'no-referrer';
    foto.classList.add('has-image');
    imagem.addEventListener('load', () => {
      if (imagem.parentNode !== foto || !imagem.naturalHeight) return;
      const proporcao = imagem.naturalWidth / imagem.naturalHeight;
      const quadro = Math.min(1.45, Math.max(0.8, proporcao));
      foto.style.setProperty('--proporcao-foto', String(quadro));
      foto.classList.toggle('foto-proporcao-extrema', proporcao / quadro > 1.2 || quadro / proporcao > 1.2);
    }, { once: true });
    imagem.addEventListener('error', () => {
      if (imagem.parentNode !== foto) return;
      foto.replaceChildren();
      foto.classList.remove('has-image');
    }, { once: true });
    foto.append(imagem);
    imagem.src = produto.imagem;
  }

  function mostrarToast(texto) {
    const toast = porId('toast');
    clearTimeout(timerToast);
    toast.textContent = texto;
    toast.hidden = false;
    toast.classList.add('show');
    timerToast = setTimeout(() => {
      toast.classList.remove('show');
      toast.hidden = true;
    }, 2500);
  }

  function aparenciaDoProduto(produto) {
    return JSON.stringify([produto.nome, produto.descricao, produto.categoria, produto.imagem, produto.fotos, produto.partes,
      produto.vegetariano, produto.vendaDireta]);
  }

  function renderizarMenu() {
    const termo = normalizar(porId('menuSearch')?.value || '');
    const visiveis = produtos.filter(produto =>
      (!categoria || produto.categoria === categoria) &&
      normalizar([produto.nome, produto.descricao, produto.categoria].join(' ')).includes(termo));

    const grade = porId('menuItems');
    porId('menuCount').textContent = visiveis.length + (visiveis.length === 1 ? ' item' : ' itens');
    if (!visiveis.length) {
      const mensagem = produtos.length ? 'Nenhum item encontrado.' : 'Os produtos ainda estão sendo preparados para o catálogo. Volte em breve.';
      if (grade.children.length !== 1 || grade.firstElementChild.textContent !== mensagem) {
        grade.replaceChildren(elemento('p', 'menu-empty', mensagem));
      }
      return;
    }
    const existentes = new Map(Array.from(grade.children, card => [card.dataset.produtoId, card]));
    const cartoes = visiveis.map(novo => {
      const anterior = existentes.get(novo.id);
      if (anterior?.atualizarProduto(novo)) return anterior;

      let produto = novo;
      const aparencia = aparenciaDoProduto(produto);
      const card = elemento('article', 'product-card');
      card.dataset.produtoId = produto.id;
      const foto = botao('product-photo', '', 'Ver detalhes de ' + produto.nome);
      foto.dataset.product = produto.id;
      preencherFoto(foto, produto);
      const info = elemento('div', 'product-info');
      const titulo = elemento('h3', 'product-name', produto.nome);
      const descricao = elemento('p', 'product-description', produto.descricao);
      const compra = elemento('div', 'product-actions');
      const abrir = botao('add-product', '+', 'Personalizar ' + produto.nome);
      abrir.dataset.product = produto.id;
      const preco = elemento('strong', 'product-price', moeda(produto.preco));
      compra.append(preco, abrir);
      info.append(titulo);
      if (produto.descricao) info.append(descricao);
      info.append(compra);
      const imagem = elemento('div', 'product-media');
      imagem.append(foto);
      if (produto.vegetariano) imagem.append(elemento('span', 'product-vegetariano', 'Vegetariano'));
      card.append(imagem, info);
      const controles = produto.vendaDireta ? elemento('div', 'stepper product-stepper') : null;
      let menos, mais, quantidade;
      if (controles) {
        menos = botao('add-product', '−', 'Diminuir ' + produto.nome);
        mais = botao('add-product', '+', 'Adicionar ' + produto.nome);
        quantidade = elemento('output', '', '0');
        quantidade.setAttribute('aria-label', 'Quantidade na sacola');
        menos.addEventListener('click', () => alterarUnidades(produto, -1));
        mais.addEventListener('click', () => alterarUnidades(produto, 1));
        controles.append(menos, quantidade, mais);
        abrir.remove();
        compra.append(controles);
      }
      card.atualizarControles = () => {
        if (!controles) return;
        const chave = chaveDaLinha(produto, []);
        const naSacola = carrinho.get(chave)?.quantidade || 0;
        quantidade.textContent = naSacola;
        menos.disabled = preparando || naSacola === 0;
        mais.disabled = preparando || !podeMontarSacola() ||
          (!naSacola && carrinho.size >= limiteLinhas) || limiteParaLinha(produto, []) === 0;
      };
      card.atualizarProduto = atualizado => {
        if (aparencia !== aparenciaDoProduto(atualizado)) return false;
        if (produto.preco !== atualizado.preco) preco.textContent = moeda(atualizado.preco);
        produto = atualizado;
        card.atualizarControles();
        return true;
      };
      card.atualizarControles();
      return card;
    });
    trocarFilhosSeMudaram(grade, cartoes);
  }

  function precoUnitario(linha) {
    return linha.produto.preco * (linha.fardo ?? 1) + linha.adicionais.reduce((total, adicional) => total + adicional.preco, 0);
  }

  function totais(itens) {
    return itens.reduce((resumo, linha) => {
      resumo.quantidade += linha.quantidade;
      resumo.valor += linha.quantidade * precoUnitario(linha);
      return resumo;
    }, { quantidade: 0, valor: 0 });
  }

  function textoAdicionais(linha) {
    const extras = new Map();
    for (const adicional of linha.adicionais) extras.set(adicional.nome, (extras.get(adicional.nome) || 0) + 1);
    const cortes = (linha.produto.receita ?? []).filter(ing => linha.reducoes?.[ing.id]).map(ing =>
      linha.reducoes[ing.id] >= ing.quantidade ? 'SEM ' + ing.nome : '−' + linha.reducoes[ing.id] + ' ' + ing.nome);
    return [...cortes, ...[...extras].map(([nome, qtd]) => '+' + qtd + ' ' + nome)].join(' · ');
  }

  function linhaCarrinho(linha) {
    const item = elemento('div', 'cart-row');
    item.dataset.cartKey = linha.chave;
    const info = elemento('div', 'cart-row-main');
    info.append(elemento('strong', 'cart-row-name', linha.produto.nome));
    if (linha.fardo) info.append(elemento('small', 'cart-row-addons', 'Fardo de ' + linha.fardo + ' unidades'));
    if (linha.adicionais.length || Object.keys(linha.reducoes ?? {}).length) info.append(elemento('small', 'cart-row-addons', textoAdicionais(linha)));

    const controles = elemento('div', 'cart-row-controls');
    const menos = botao('cart-step', '−', 'Diminuir quantidade de ' + linha.produto.nome);
    menos.dataset.cartAction = 'menos';
    const mais = botao('cart-step', '+', 'Aumentar quantidade de ' + linha.produto.nome);
    mais.dataset.cartAction = 'mais';
    const excluir = botao('cart-remove', 'Remover', 'Remover ' + linha.produto.nome + ' da sacola');
    excluir.dataset.cartAction = 'remover';
    const quantidade = elemento('span', 'cart-quantity');
    controles.append(menos, quantidade, mais, excluir);
    info.append(controles);
    const preco = elemento('strong', 'cart-row-price');
    item.append(info, preco);
    const nome = linha.produto.nome;
    const personalizacao = textoAdicionais(linha);
    item.atualizarLinha = atual => {
      if (nome !== atual.produto.nome || personalizacao !== textoAdicionais(atual)) return false;
      const valor = moeda(precoUnitario(atual) * atual.quantidade);
      if (preco.textContent !== valor) preco.textContent = valor;
      if (quantidade.textContent !== String(atual.quantidade)) quantidade.textContent = atual.quantidade;
      menos.disabled = excluir.disabled = preparando;
      mais.disabled = preparando || !podeMontarSacola() || limiteParaLinha(atual.produto, atual.adicionais, atual.fardo) === 0;
      return true;
    };
    item.atualizarLinha(linha);
    return item;
  }

  function alterarUnidades(produto, delta, fardo) {
    const chave = chaveDaLinha(produto, [], undefined, fardo);
    const linha = carrinho.get(chave);
    if (preparando || (delta < 0 && !linha)) return;
    if (delta > 0 && (!podeMontarSacola() || (!linha && carrinho.size >= limiteLinhas) ||
        limiteParaLinha(produto, [], fardo) === 0)) return;
    const quantidade = (linha?.quantidade || 0) + delta;
    if (quantidade === 0) carrinho.delete(chave);
    else carrinho.set(chave, { chave, quantidade, produto, adicionais: [], fardo });
    pedidoAlterado();
    renderizarCarrinho();
    avisarSobreSimulacao();
  }

  function renderizarCarrinho() {
    porId('menuItems').querySelectorAll('.product-card').forEach(card => card.atualizarControles?.());
    const itens = Array.from(carrinho.values());
    const { quantidade, valor } = totais(itens);
    const existentes = new Map(Array.from(cartItems.children, item => [item.dataset.cartKey, item]));
    const linhas = itens.map(linha => {
      const anterior = existentes.get(linha.chave);
      return anterior?.atualizarLinha(linha) ? anterior : linhaCarrinho(linha);
    });
    trocarFilhosSeMudaram(cartItems, linhas);
    const confirmou = !porId('receipt').hidden;
    emptyCart.hidden = quantidade > 0 || confirmou;
    const simulacao = emSimulacao();
    porId('cartCheckout').hidden = confirmou || !catalogoDisponivel;
    porId('cartSimulacao').hidden = confirmou || !simulacao;
    porId('cartSubtotalEstimado').textContent = moeda(valor);
    porId('cartVerificarAtendimento').disabled = consultandoCardapio;
    const estadoSacola = porId('cartEstado');
    estadoSacola.hidden = confirmou || catalogoDisponivel || simulacao;
    estadoSacola.textContent = porId('avisoAtendimento').textContent;
    const taxa = modalidade === 'entrega' ? taxaEntrega : 0;
    porId('comprador').disabled = porId('cancelCheckout').disabled = preparando || !!tentativa;
    porId('dadosEntrega').hidden = modalidade !== 'entrega';
    porId('dadosEntrega').disabled = preparando || !!tentativa || modalidade !== 'entrega';
    porId('checkoutSubtotal').textContent = moeda(valor);
    porId('pickupInfo').hidden = modalidade !== 'retirada';
    porId('pickupAddress').textContent = pontoRetirada?.endereco || 'Confirme o endereço com a loja.';
    const maps = porId('pickupMaps');
    maps.hidden = !/^https:\/\//.test(pontoRetirada?.maps);
    if (!maps.hidden) maps.href = pontoRetirada.maps;
    else maps.removeAttribute('href');
    porId('orderMode').disabled = preparando || !!tentativa;
    porId('deliveryMode').disabled = taxaEntrega === null;
    porId('deliveryStatus').textContent = taxaEntrega === null ? 'Entrega indisponível no momento.' : '';
    porId('deliveryFee').textContent = !modalidade ? '—' : taxa === null ? 'Indisponível' : moeda(taxa);
    porId('orderTotal').textContent = !modalidade ? '—' : taxa === null ? '—' : moeda(valor + taxa);
    porId('cartSubtotal').textContent = moeda(valor);
    porId('cartCount').textContent = quantidade;
    porId('mobileCartPrice').textContent = catalogoDisponivel ? (taxa === null ? '—' : moeda(valor + taxa)) : moeda(valor);
    porId('mobileCartRotulo').textContent = simulacao ? 'Ver simulação' : 'Ver pedido';
    porId('mobileCart').setAttribute('aria-label', simulacao ? 'Ver simulação' : 'Ver meu pedido');
    porId('mobileCartCount').textContent = quantidade;
    porId('mobileCart').hidden = quantidade === 0;
    porId('confirmCheckout').disabled = !modalidade || preparando || consultandoCardapio ||
      (modalidade === 'entrega' && consultandoTarifa) || taxa === null || !catalogoDisponivel || !quantidade || estoqueInsuficiente();
    porId('confirmCheckout').textContent = tentativa && !preparando ? 'Retomar o mesmo pedido' : 'Continuar no WhatsApp';
    if (tentativa) porId('confirmCheckout').disabled = preparando;
    porId('sendOrder').disabled = preparando || consultandoCardapio ||
      !catalogoDisponivel || quantidade === 0 || estoqueInsuficiente();
    porId('sendOrder').firstChild.textContent = preparando ? 'Enviando… ' : 'Enviar pedido ';
    porId('heroPedido').hidden = !catalogoDisponivel;
  }

  function adicionaisEscolhidos() {
    if (produtoAberto.receita) return produtoAberto.adicionais.flatMap(adicional =>
      Array(Math.max(0, mudancas.get(adicional.id.slice(4)) || 0)).fill(adicional));
    const marcados = new Set(Array.from(porId('detailAddons').querySelectorAll('input:checked'), campo => campo.value));
    return produtoAberto.adicionais.filter(adicional => marcados.has(String(adicional.id)));
  }

  function reducoesEscolhidas() {
    return Object.fromEntries([...mudancas].filter(([, qtd]) => qtd < 0).sort().map(([id, qtd]) => [id, -qtd]));
  }

  function chaveDaLinha(produto, adicionais, reducoes, fardo) {
    return JSON.stringify([produto.id, adicionais.map(adicional => String(adicional.id)), reducoes, fardo]);
  }

  function controlesMontagem(area) {
    if (!produtoAberto.receita) return false;
    const itens = new Map(produtoAberto.receita.map(ing => [ing.id, ing]));
    for (const extra of produtoAberto.adicionais) {
      const id = extra.id.slice(4);
      if (!itens.has(id)) itens.set(id, { id, nome: extra.nome, quantidade: 0 });
    }
    const campos = elemento('fieldset');
    campos.append(elemento('legend', '', 'Monte seu hambúrguer'));
    for (const ing of itens.values()) {
      const extra = produtoAberto.adicionais.find(a => a.id === 'ing_' + ing.id);
      const linha = elemento('div', 'addon-option montagem-ingrediente');
      const detalhes = elemento('span', 'addon-details', ing.nome);
      detalhes.append(elemento('small', 'addon-availability', extra ? '+' + moeda(extra.preco) + ' por extra' : 'Somente na receita'));
      const menos = botao('cart-step', '−', 'Diminuir ' + ing.nome);
      const mais = botao('cart-step', '+', 'Aumentar ' + ing.nome);
      const valor = elemento('output');
      valor.setAttribute('aria-label', 'Quantidade de ' + ing.nome);
      const controles = elemento('span', 'stepper');
      controles.append(menos, valor, mais);
      linha.append(detalhes, controles);
      linha.atualizar = () => {
        const ajuste = mudancas.get(ing.id) || 0;
        valor.textContent = Math.max(0, ing.quantidade + ajuste).toLocaleString('pt-BR');
        menos.disabled = ajuste <= -Math.ceil(ing.quantidade);
        mais.disabled = ajuste >= 0 && (!extra || adicionaisEscolhidos().length >= limiteAdicionais);
      };
      for (const [botao, delta] of [[menos, -1], [mais, 1]]) {
        botao.addEventListener('click', () => {
          mudancas.set(ing.id, (mudancas.get(ing.id) || 0) + delta);
          renderizarQuantidade();
          avisarSobreSimulacao();
        });
      }
      campos.append(linha);
    }
    area.replaceChildren(campos);
    area.hidden = itens.size === 0;
    return true;
  }

  function saldoForaDaSacola(produto, adicional) {
    if (!adicional && produto.partes) {
      return Math.min(...produto.partes.map(({id,q})=>{
        const componente=produtos.find(p=>p.id===id);
        return componente && !componente.partes ? Math.floor(saldoForaDaSacola(componente)/q) : -1;
      }));
    }
    let saldo = adicional ? adicional.quantidadeDisponivel : produto.quantidadeDisponivel;
    if (saldo === null) return Infinity;
    for (const linha of carrinho.values()) {
      if (!adicional && linha.produto.partes) {
        saldo -= linha.quantidade * (linha.produto.partes.find(p=>p.id===produto.id)?.q || 0);
      }
      if (linha.produto.id === produto.id && (!adicional || linha.adicionais.some(escolhido => escolhido.id === adicional.id))) {
        saldo -= linha.quantidade * (linha.fardo ?? 1);
      }
    }
    return saldo;
  }

  function limiteParaLinha(produto, adicionais, fardo) {
    const linhas = [...carrinho.values()];
    const semControle = produto.quantidadeDisponivel === null;
    const unidadesDoProduto = linhas.reduce((n, linha) => n + (linha.produto.id === produto.id ? linha.quantidade : 0), 0);
    const orcamento = limiteTotalCentavos - totais(linhas).valor;
    return Math.max(0, Math.min(Math.floor(saldoForaDaSacola(produto) / (fardo ?? 1)),
      semControle ? limiteSemEstoque - unidadesDoProduto : Infinity,
      Math.floor(orcamento / precoUnitario({ produto, adicionais, fardo })),
      ...adicionais.map(adicional => saldoForaDaSacola(produto, adicional))));
  }

  function estoqueInsuficiente() {
    return Array.from(carrinho.values()).some(linha => saldoForaDaSacola(linha.produto) < 0 ||
      linha.adicionais.some(adicional => saldoForaDaSacola(linha.produto, adicional) < 0));
  }

  function edicaoDireta() {
    return produtoAberto.vendaDireta && !produtoAberto.receita && !produtoAberto.adicionais.length;
  }

  function linhaDireta() {
    return carrinho.get(chaveDaLinha(produtoAberto, [], undefined, fardoAberto));
  }

  function renderizarQuantidade() {
    const adicionais = adicionaisEscolhidos();
    porId('detailAddons').querySelectorAll('.montagem-ingrediente').forEach(linha => linha.atualizar());
    const limite = limiteParaLinha(produtoAberto, adicionais, fardoAberto);
    if (!edicaoDireta()) quantidadeAberta = Math.min(limite, Math.max(1, quantidadeAberta));
    const preco = precoUnitario({ produto: produtoAberto, adicionais, fardo: fardoAberto });
    const disponibilidade = porId('detailAvailability');
    const saldo = Math.floor(Math.min(saldoForaDaSacola(produtoAberto),
      ...adicionais.map(a => saldoForaDaSacola(produtoAberto, a))) / (fardoAberto ?? 1));
    const textoSaldo = fardoAberto
      ? (saldo === 1 ? '1 fardo disponível' : saldo.toLocaleString('pt-BR') + ' fardos disponíveis')
      : (saldo === 1 ? '1 unidade disponível' : saldo.toLocaleString('pt-BR') + ' unidades disponíveis');
    disponibilidade.textContent = saldo <= 0 ? 'Nenhuma unidade restante para adicionar.'
      : saldo === Infinity ? 'Disponível' : textoSaldo;
    disponibilidade.toggleAttribute('data-esgotado', saldo <= 0);
    if (edicaoDireta()) {
      const qtd = linhaDireta()?.quantidade || 0;
      const bloqueado = preparando || !podeMontarSacola() || limite === 0 ||
        (!qtd && carrinho.size >= limiteLinhas);
      porId('detailQuantity').textContent = qtd;
      porId('detailMinus').disabled = preparando || qtd === 0;
      porId('detailPlus').disabled = bloqueado;
      const concluir = qtd > 0 || editouDireto;
      const botao = porId('addToCart');
      botao.disabled = !concluir && bloqueado;
      botao.firstChild.textContent = concluir ? 'Pronto ' : 'Adicionar 1 ';
      porId('detailPrice').textContent = moeda(preco * (concluir ? qtd : 1));
      return;
    }
    porId('detailQuantity').textContent = quantidadeAberta;
    porId('detailPrice').textContent = moeda(preco * quantidadeAberta);
    porId('detailMinus').disabled = quantidadeAberta <= 1;
    porId('detailPlus').disabled = quantidadeAberta >= limite;
    const adicionar = porId('addToCart');
    adicionar.disabled = preparando || !podeMontarSacola() || limite === 0;
    adicionar.firstChild.textContent = emSimulacao() ? 'Adicionar à simulação ' : 'Adicionar ';
  }

  function abrirProduto(id) {
    if (preparando) return;
    produtoAberto = produtos.find(produto => produto.id === id);
    if (!produtoAberto) return;
    quantidadeAberta = 1;
    fardoAberto = undefined;
    editouDireto = false;
    porId('detailFormato').hidden = !produtoAberto.unidadesPorFardo;
    porId('detailFormatoUnidade').checked = true;
    porId('detailFormatoFardoRotulo').textContent = produtoAberto.unidadesPorFardo
      ? 'Fardo (' + produtoAberto.unidadesPorFardo + ' unidades)' : 'Fardo';
    mudancas.clear();
    preencherFoto(porId('detailPhoto'), produtoAberto);
    porId('detailTitle').textContent = produtoAberto.nome;
    porId('detailDescription').textContent = produtoAberto.descricao;
    const area = porId('detailAddons');
    if (controlesMontagem(area)) {
      renderizarQuantidade();
      dialog.showModal();
      return;
    }
    const opcoes = produtoAberto.adicionais.map(adicional => {
      const label = elemento('label', 'addon-option');
      const campo = elemento('input');
      campo.type = 'checkbox';
      campo.value = adicional.id;
      const saldo = Math.min(saldoForaDaSacola(produtoAberto), saldoForaDaSacola(produtoAberto, adicional));
      campo.disabled = saldo <= 0;
      label.classList.toggle('addon-unavailable', campo.disabled);
      const disponibilidade = campo.disabled ? 'Sem porções disponíveis' : saldo === Infinity ? 'Disponível'
        : saldo === 1 ? '1 porção disponível' : saldo.toLocaleString('pt-BR') + ' porções disponíveis';
      const detalhes = elemento('span', 'addon-details');
      detalhes.append(elemento('span', 'addon-name', adicional.nome), elemento('small', 'addon-availability', disponibilidade));
      label.append(campo, detalhes, elemento('strong', 'addon-price', '+ ' + moeda(adicional.preco)));
      return label;
    });
    area.replaceChildren();
    area.hidden = !opcoes.length;
    if (opcoes.length) {
      const campos = elemento('fieldset');
      campos.append(elemento('legend', '', 'Adicionar por fora'), ...opcoes);
      area.append(campos);
    }
    renderizarQuantidade();
    dialog.showModal();
  }

  function adicionarAoCarrinho() {
    if (produtoAberto && edicaoDireta()) {
      if (!linhaDireta() && !editouDireto) alterarUnidades(produtoAberto, 1, fardoAberto);
      dialog.close();
      return;
    }
    if (preparando || !podeMontarSacola() || !produtoAberto) return;
    const escolhidos = adicionaisEscolhidos();
    const reducoes = produtoAberto.receita ? reducoesEscolhidas() : undefined;
    const chave = chaveDaLinha(produtoAberto, escolhidos, reducoes, fardoAberto);
    const limite = limiteParaLinha(produtoAberto, escolhidos, fardoAberto);
    if (quantidadeAberta < 1 || quantidadeAberta > limite) return;
    const atual = carrinho.get(chave);
    if (atual) atual.quantidade += quantidadeAberta;
    else {
      if (carrinho.size >= limiteLinhas) {
        mostrarToast('A sacola chegou ao limite de itens diferentes.');
        return;
      }
      carrinho.set(chave, { chave, quantidade: quantidadeAberta, produto: produtoAberto, adicionais: escolhidos, reducoes, fardo: fardoAberto });
    }
    pedidoAlterado();
    renderizarCarrinho();
    dialog.close();
    mostrarToast(produtoAberto.nome + ' foi para a sacola.');
    avisarSobreSimulacao();
  }


  function textoFeedback(mensagem) {
    const feedback = porId('sendFeedback');
    porId('checkoutFeedback').textContent = feedback.textContent = mensagem;
    feedback.hidden = !mensagem;
  }

  function pedidoAlterado() {
    porId('receipt').hidden = true;
    textoFeedback(estoqueInsuficiente() ? 'Reduza a quantidade dos itens que ultrapassam a disponibilidade.' : '');
  }

  async function api(acao, dados = {}) {
    const controle = new AbortController();
    const timeout = setTimeout(() => controle.abort(), 12000);
    try {
      const resposta = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: acao, ...dados }),
        signal: controle.signal,
      });
      const corpo = await resposta.json();
      if (!resposta.ok) throw Object.assign(new Error(texto(corpo.message)), { code: corpo.code, status: resposta.status });
      return corpo;
    } finally {
      clearTimeout(timeout);
    }
  }

  function atualizarProdutos(lista) {
    const quantidade = item => Number.isSafeInteger(item.quantidadeDisponivel) && item.quantidadeDisponivel >= 0
      ? item.quantidadeDisponivel : null;
    produtos = lista.filter(itemValido).map(produto => ({
      id: String(produto.id),
      nome: texto(produto.nome),
      descricao: texto(produto.descricao),
      categoria: texto(produto.categoria) || 'Outros',
      preco: produto.preco,
      quantidadeDisponivel: quantidade(produto),
      vendaDireta: produto.vendaDireta === true,
      unidadesPorFardo: produto.unidadesPorFardo,
      vegetariano: produto.vegetariano === true,
      receita: Array.isArray(produto.receita) ? produto.receita : null,
      adicionais: Array.isArray(produto.adicionais) ? produto.adicionais.filter(itemValido).map(adicional => ({
        id: String(adicional.id), nome: texto(adicional.nome), preco: adicional.preco, quantidadeDisponivel: quantidade(adicional),
      })) : [],
      imagem: imagemPermitida(produto.imagem),
      partes: produto.partes,
      fotos: (produto.fotos||[]).map(imagemPermitida).filter(Boolean),
    }));

    const porProduto = new Map(produtos.map(produto => [produto.id, produto]));
    if (dialog.open && produtoAberto) {
      const atualizado = porProduto.get(produtoAberto.id);
      if (JSON.stringify(atualizado) === JSON.stringify(produtoAberto)) produtoAberto = atualizado;
      else {
        dialog.close();
        mostrarToast('O produto mudou. Abra a foto novamente para conferir.');
      }
    }
    for (const [chave, linha] of carrinho) {
      const produto = porProduto.get(linha.produto.id);
      if (!produto) {
        carrinho.delete(chave);
        continue;
      }
      if (linha.fardo && produto.unidadesPorFardo !== linha.fardo) {
        carrinho.delete(chave);
        textoFeedback('O tamanho do fardo mudou. Escolha o fardo novamente.');
        continue;
      }
      const adicionais = linha.adicionais.map(anterior =>
        produto.adicionais.find(atual => String(atual.id) === String(anterior.id)));
      if (adicionais.some(adicional => !adicional)) {
        carrinho.delete(chave);
        continue;
      }
      Object.assign(linha, { produto, adicionais });
    }
  }

  // Em Voltar sem cache da página, o navegador pode restaurar a posição
  // antes de a grade ter altura suficiente. Não intervir em navegações novas.
  let retorno = performance.getEntriesByType('navigation')[0]?.type === 'back_forward'
    ? history.state?.reiPosicaoCatalogo : undefined;
  for (const evento of ['pointerdown', 'touchstart', 'wheel', 'keydown']) {
    window.addEventListener(evento, () => { retorno = undefined; }, { once: true, passive: true });
  }
  window.addEventListener('pagehide', () => {
    try {
      history.replaceState({ ...history.state, reiPosicaoCatalogo: window.scrollY }, '');
    } catch { /* A restauração nativa continua ativa. */ }
  });

  function preservarPosicaoNaSacola(atualizar) {
    // Meça só na hora da atualização, para respeitar a rolagem durante a consulta.
    // No primeiro carregamento a sacola aparece só porque a grade ainda está vazia.
    if (!cardapioCarregado && (Number.isFinite(retorno) || !['#cart', '#cartTitle'].includes(location.hash))) {
      atualizar();
      if (cardapioCarregado && Number.isFinite(retorno)) {
        // Interrompe a animação nativa da âncora depois do layout da grade.
        requestAnimationFrame(() => {
          if (!Number.isFinite(retorno)) return;
          window.scrollTo({ top: retorno, behavior: 'instant' });
          retorno = undefined;
        });
      }
      return;
    }
    const antes = cart.getBoundingClientRect();
    atualizar();
    if (antes.bottom <= 0 || antes.top >= window.innerHeight) return;
    const delta = cart.getBoundingClientRect().top - antes.top;
    if (Math.abs(delta) >= 1) window.scrollBy({ top: delta, behavior: 'instant' });
  }

  async function carregarCardapio() {
    const consulta = ++consultaCatalogo;
    const inicioConsulta = Date.now();
    clearTimeout(relogioAtendimento);
    consultandoCardapio = true;
    consultandoTarifa = false;
    porId('cartVerificarAtendimento').disabled = true;
    porId('sendOrder').disabled = true;
    const feedback = porId('menuFeedback');
    const retry = porId('retryMenu');
    retry.disabled = true;
    if (!cardapioCarregado) {
      retry.hidden = true;
      feedback.hidden = false;
      feedback.textContent = 'Carregando cardápio…';
    }
    let cardapio;
    let erro;
    try {
      cardapio = await api('catalog');
      if (!Array.isArray(cardapio.produtos)) throw new Error('Cardápio inválido');
    } catch (falha) {
      erro = falha;
    }
    if (consulta !== consultaCatalogo) return;

    preservarPosicaoNaSacola(() => {
      consultandoCardapio = false;
      retry.disabled = false;
      if (erro) {
        if (erro.code === 'CATALOGO_PAUSADO') {
          mostrarAtendimento({ estado: 'pausado' });
          feedback.hidden = true;
          retry.hidden = true;
        } else if (cardapioCarregado && emSimulacao()) {
          mostrarToast('Não foi possível atualizar o cardápio agora.');
        } else {
          mostrarAtendimento();
          feedback.hidden = false;
          feedback.textContent = 'O cardápio está indisponível agora.';
          retry.hidden = false;
        }
      } else {
        const simulandoAntes = emSimulacao();
        atualizarProdutos(cardapio.produtos);
        mostrarAtendimento(cardapio.atendimento, inicioConsulta);
        if (catalogoDisponivel) {
          void atualizarTarifa();
          if (simulandoAntes && carrinho.size) {
            textoFeedback(estoqueInsuficiente() ? 'O atendimento voltou e a disponibilidade mudou. Reduza a quantidade na sacola.' :
              'O atendimento voltou. Confira os preços e as quantidades antes de enviar.');
          }
        }
        renderizarCategorias();
        renderizarMenu();
        cardapioCarregado = true;
        feedback.hidden = true;
        retry.hidden = true;
      }
      renderizarCarrinho();
    });
  }

  function atualizarHorario() {
    const status = { aberto: 'Aberto', fechado: 'Fechado', pausado: 'Pedidos pausados' };
    const atual = status[porId('avisoAtendimento').dataset.estado] ||
      (consultandoCardapio ? 'Consultando atendimento' : 'Atendimento indisponível');
    const semana = avisoDaLoja?.horario;
    const resumo = semana?.startsWith('Todos os dias · ') ? semana.slice('Todos os dias · '.length) : 'Ver horários';
    porId('verHorario').textContent = atual + ' · ' + resumo;
    porId('verHorario').setAttribute('aria-label', atual + '. Ver horários de atendimento');
    porId('avisoTitulo').textContent = atual;
    porId('avisoTexto').textContent = avisoDaLoja?.ativo ? avisoDaLoja.texto : '';
    porId('avisoHorario').textContent = avisoDaLoja?.horario || 'Horários indisponíveis no momento.';
    porId('recadoLoja').textContent = porId('avisoTexto').textContent;
    porId('recadoLoja').hidden = !porId('recadoLoja').textContent;
  }

  porId('verHorario').addEventListener('click', () => {
    atualizarHorario();
    janelaAviso.showModal();
    void mostrarAviso();
  });

  function avisarSobreSimulacao() {
    if (!emSimulacao() || estadoComAviso === estadoAtendimento) return;
    estadoComAviso = estadoAtendimento;
    mostrarToast('Sacola de simulação. O envio estará disponível quando a loja abrir.');
  }

  function mostrarAtendimento(atendimento, inicioConsulta = Date.now()) {
    const aviso = porId('avisoAtendimento');
    const mudanca = Date.parse(atendimento?.mudancaEm);
    const agora = Date.now();
    // Uma resposta iniciada antes da virada não pode reativar a compra depois dela.
    const expirado = mudanca >= inicioConsulta && mudanca <= agora;
    const anterior = estadoAtendimento;
    if (!expirado) estadoAtendimento = atendimento?.estado;
    if (estadoAtendimento && estadoAtendimento !== anterior) estadoComAviso = undefined;
    catalogoDisponivel = !expirado && estadoAtendimento === 'aberto';
    if (!catalogoDisponivel) taxaEntrega = null;
    aviso.hidden = catalogoDisponivel;
    aviso.dataset.estado = expirado ? '' : estadoAtendimento ?? '';
    let mensagem = expirado ? 'Conferindo o horário de atendimento…' : 'Não foi possível conferir o horário de atendimento.';
    if (!expirado && estadoAtendimento === 'pausado') mensagem = 'Pedidos temporariamente pausados. Volte mais tarde.';
    if (!expirado && estadoAtendimento === 'fechado') {
      mensagem = 'Pedidos encerrados neste horário.';
      if (Number.isFinite(mudanca)) {
        const proxima = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit',
          month: '2-digit', hour: '2-digit', minute: '2-digit', timeZone: 'America/Sao_Paulo' });
        mensagem += ' Próxima abertura: ' + proxima.format(mudanca) + '.';
      }
    }
    aviso.textContent = catalogoDisponivel ? '' : mensagem;
    if (dialog.open && produtoAberto) renderizarQuantidade();
    atualizarHorario();
    clearTimeout(relogioAtendimento);
    validadeAtendimento = mudanca > agora || expirado ? mudanca : undefined;
    if (validadeAtendimento !== undefined) {
      relogioAtendimento = setTimeout(revalidarAtendimento, Math.max(300, mudanca - agora + 200));
    } else if (emSimulacao()) {
      relogioAtendimento = setTimeout(() => {
        if (!document.hidden) revalidarAtendimento();
      }, 60_000);
    }
  }

  function revalidarAtendimento() {
    if (consultandoCardapio || preparando || tentativa) return;
    carregarCardapio();
  }

  function referenciaDoPedido(pedido) {
    const ref = pedido.referenciaPublica;
    if (!Number.isSafeInteger(ref?.numero) || ref.numero < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(ref.dataOperacional)) return pedido.referencia;
    return '#' + ref.numero + ' · ' + ref.dataOperacional.split('-').reverse().join('/');
  }

  function linkWhatsApp(pedido, contato) {
    if (pedido?.modalidade !== modalidade || pedido.subtotalItens !== pedido.total ||
        !Number.isSafeInteger(pedido.taxaEntrega) || pedido.taxaEntrega < 0 ||
        (modalidade === 'retirada' && pedido.taxaEntrega !== 0) ||
        pedido.totalComEntrega !== pedido.subtotalItens + pedido.taxaEntrega) throw new Error('Confira o recibo');
    if (!pedido || !/^[a-z0-9-]{3,32}$/i.test(pedido.referencia) ||
        !Number.isSafeInteger(pedido.total) || !Array.isArray(pedido.itens)) {
      throw new Error('Resposta de pedido inválida');
    }
    const vistos=new Set();
    const linhas = pedido.itens.filter(({combo})=>{
      if (!combo) return true;
      if (vistos.has(combo.versao)) return false;
      vistos.add(combo.versao);
      return true;
    }).map(linha => {
      if (linha.combo) {
        const c=linha.combo;
        return c.quantidade+' × Combo '+c.nome+' — '+moeda(c.quantidade*c.preco);
      }
      const nomes = linha.adicionais.map(adicional => adicional.nome).join(', ');
      const unitario = linha.adicionais.reduce((valor, extra) => valor + extra.preco, linha.preco);
      const formato = linha.fardo ? ' (fardo de ' + linha.fardo + ' unidades)' : '';
      return linha.quantidade + ' × ' + linha.nome + formato + (nomes ? ' (+ ' + nomes + ')' : '') +
        ' — ' + moeda(unitario * linha.quantidade);
    });
    const mensagem = ['Olá! Fiz o pedido ' + referenciaDoPedido(pedido) + ' pelo cardápio da Rei da Chapa.',
      'Comprador: ' + contato.nome + ' • ' + contato.telefone,
      ...(modalidade === 'entrega'
        ? ['Entrega: ' + contato.endereco, 'Recebedor: ' + (contato.recebedor || contato.nome)]
        : ['Retirada: ' + (pedido.retirada?.endereco || 'confirmar endereço com a loja'), pedido.retirada?.maps || '']),
      '', ...linhas, '', 'Subtotal: ' + moeda(pedido.subtotalItens),
      'Taxa de entrega: ' + moeda(pedido.taxaEntrega), 'Total: ' + moeda(pedido.totalComEntrega), '',
      'Podemos continuar o atendimento por aqui?'].join('\n');
    return 'https://wa.me/' + whatsapp + '?text=' + encodeURIComponent(mensagem);
  }

  // Persistir só dois UUIDs aleatórios. Nunca guardar o formulário ou o recibo.
  const chaveLocal = 'rei.checkout.v1';
  let referenciaAtiva = null;
  function lerTentativa() {
    const gravado = localStorage.getItem(chaveLocal);
    if (!gravado) return null;
    const { requestId, chaveRetomada } = JSON.parse(gravado);
    const formato = /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
    if (!formato.test(requestId) || !formato.test(chaveRetomada)) throw new Error('Tentativa inválida');
    return { requestId, chaveRetomada };
  }

  function avisoRetomada(texto, repetir = false) {
    porId('retomadaPedido').hidden = false;
    porId('resumoRetomada').textContent = texto;
    porId('consultarRetomada').hidden = !repetir;
    porId('novaSacola').hidden = repetir;
    porId('continuarConversa').hidden = true;
    porId('continuarConversa').removeAttribute('href');
  }

  async function consultarTentativa(chaves) {
    const anterior = await api('recoverCheckout', chaves);
    if (lerTentativa()?.requestId !== chaves.requestId) throw new Error('A tentativa mudou');
    if (anterior.estado === 'ausente') {
      porId('retomadaPedido').hidden = true;
      return false;
    }
    if (anterior.estado === 'recebido') {
      if (!/^[a-z0-9-]{3,32}$/i.test(anterior.referencia) ||
          !['retirada','entrega'].includes(anterior.modalidade) ||
          ![anterior.subtotalItens, anterior.taxaEntrega, anterior.totalComEntrega].every(Number.isSafeInteger) ||
          anterior.totalComEntrega !== anterior.subtotalItens + anterior.taxaEntrega) throw new Error('Recibo inválido');
      const ref = referenciaDoPedido(anterior);
      avisoRetomada('Pedido ' + ref + ' já recebido. Se já enviou a mensagem, aguarde a loja.');
      const msg = ['Olá! Quero continuar o pedido ' + ref + '.', anterior.modalidade === 'entrega' ? 'Entrega' : 'Retirada',
        'Subtotal: ' + moeda(anterior.subtotalItens), 'Taxa de entrega: ' + moeda(anterior.taxaEntrega),
        'Total: ' + moeda(anterior.totalComEntrega)].join('\n');
      porId('continuarConversa').href = 'https://wa.me/' + whatsapp + '?text=' + encodeURIComponent(msg);
      porId('continuarConversa').hidden = false;
    } else if (['encerrado','expirado'].includes(anterior.estado)) {
      avisoRetomada('O prazo para retomar terminou ou o pedido foi encerrado. Confira com a loja antes de fazer outro.');
    } else throw new Error('Situação desconhecida');
    referenciaAtiva = chaves.requestId;
    return true;
  }

  async function recuperarPedido() {
    if (preparando || tentativa) return;
    try {
      const chaves = lerTentativa();
      if (!chaves) { porId('retomadaPedido').hidden = true; return; }
      await consultarTentativa(chaves);
    } catch {
      avisoRetomada('Não foi possível verificar o pedido anterior. Confira a conexão antes de continuar.', true);
    }
  }

  async function iniciarTentativa() {
    if (!navigator.locks) throw new Error('Sem exclusão entre abas');
    return navigator.locks.request(chaveLocal, async () => {
      const pendente = lerTentativa();
      if (pendente) return await consultarTentativa(pendente) ? null : pendente;
      const nova = {requestId: crypto.randomUUID(), chaveRetomada: crypto.randomUUID()};
      localStorage.setItem(chaveLocal, JSON.stringify(nova));
      if (lerTentativa()?.requestId !== nova.requestId) throw new Error('Sem armazenamento');
      return nova;
    });
  }
  porId('consultarRetomada').onclick = recuperarPedido;
  porId('novaSacola').onclick = async () => {
    if (preparando || tentativa || !navigator.locks ||
        !confirm('O pedido anterior não será cancelado. Deseja iniciar outro pedido?')) return;
    await navigator.locks.request(chaveLocal, () => {
      if (referenciaAtiva && lerTentativa()?.requestId === referenciaAtiva) {
        localStorage.removeItem(chaveLocal);
        porId('receipt').hidden = porId('retomadaPedido').hidden = true;
        porId('receiptWhatsapp').removeAttribute('href');
        referenciaAtiva = null;
        renderizarCarrinho();
      }
    });
    await recuperarPedido();
  };
  window.addEventListener('storage', e => { if (e.key === chaveLocal) recuperarPedido(); });
  window.addEventListener('pageshow', recuperarPedido);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) recuperarPedido(); });

  async function enviarPedido() {
    if (preparando || !tentativa && (consultandoCardapio || (modalidade === 'entrega' && (consultandoTarifa || taxaEntrega === null)) ||
        !catalogoDisponivel || !carrinho.size || estoqueInsuficiente())) return;
    if (!tentativa && validadeAtendimento !== undefined && Date.now() >= validadeAtendimento) {
      revalidarAtendimento();
      return;
    }

    preparando = true;
    textoFeedback('');
    renderizarCarrinho();
    let janela;
    try {
      janela = window.open('about:blank', '_blank');
      if (janela) janela.opener = null;
    } catch {}
    try {
      const linhas = Array.from(carrinho.values());
      const telefone = porId('buyerPhone').value.trim();
      const contato = { nome: porId('buyerName').value.trim(), telefone };
      if (modalidade === 'entrega') {
        contato.endereco = porId('destination').value.trim();
        const outro = porId('recipient').value.trim();
        if (outro) contato.recebedor = outro;
      }
      if (!tentativa) {
        const chaves = await iniciarTentativa();
        if (!chaves) {
          janela?.close();
          porId('checkout').close();
          porId('retomadaPedido').scrollIntoView({block:'center'});
          return;
        }
        tentativa = {
          contato, ...chaves,
          modalidade, taxaEntregaEsperada: modalidade === 'entrega' ? taxaEntrega : 0,
          totalEsperado: totais(linhas).valor,
          itens: linhas.map(linha => ({
            produtoId: linha.produto.id,
            quantidade: linha.quantidade,
            adicionais: linha.adicionais.map(adicional => String(adicional.id)),
            reducoes: linha.reducoes,
            fardo: linha.fardo,
          })),
        };
      }
      if (lerTentativa()?.requestId !== tentativa.requestId) {
        tentativa = null;
        janela?.close();
        textoFeedback('A tentativa mudou em outra aba. Reabra o cardápio antes de continuar.');
        return;
      }
      const { pedido } = await api('checkout', tentativa);
      const link = linkWhatsApp(pedido, tentativa.contato);
      referenciaAtiva = tentativa.requestId;
      tentativa = null;
      porId('checkout').close();
      porId('checkoutForm').reset();
      modalidade = '';
      porId('receiptRef').textContent = pedido.referenciaPublica ? 'Pedido ' + referenciaDoPedido(pedido) : pedido.referencia;
      porId('receiptWhatsapp').href = link;
      porId('receipt').hidden = false;
      carrinho.clear();
      try {
        if (janela && !janela.closed) janela.location.replace(link);
      } catch {
        janela?.close();
      }
      await carregarCardapio();
    } catch (erro) {
      janela?.close();
      if (!tentativa) {
        textoFeedback('Não foi possível proteger a tentativa. Confira a conexão e permita armazenamento neste navegador.');
        return;
      }
      if (!erro.status || erro.status >= 500) {
        textoFeedback('Resposta não recebida. Retome o mesmo pedido quando a conexão voltar.');
        return;
      }
      tentativa = null;
      if (erro.code === 'REQUISICAO_CONFLITANTE' || erro.code === 'RETOMADA_ENCERRADA') {
        porId('checkout').close();
        avisoRetomada('Esta tentativa já foi usada. Confira o pedido anterior antes de continuar.', true);
        porId('retomadaPedido').scrollIntoView({block:'center'});
      } else if (erro.code === 'CATALOGO_PAUSADO' || erro.code === 'FORA_DO_HORARIO') {
        mostrarAtendimento({ estado: erro.code === 'CATALOGO_PAUSADO' ? 'pausado' : 'fechado' });
        textoFeedback(porId('avisoAtendimento').textContent);
        await carregarCardapio();
      } else if (erro.code === 'ESTOQUE_ALTERADO' || erro.code === 'CATALOGO_ALTERADO' || erro.code === 'CATALOGO_DESATUALIZADO') {
        catalogoDisponivel = false;
        await carregarCardapio();
        textoFeedback(erro.code === 'ESTOQUE_ALTERADO' || estoqueInsuficiente() ? 'A quantidade disponível mudou. Confira sua sacola.'
          : 'O cardápio mudou. Confira de novo os itens e os preços da sua sacola.');
      } else if (erro.code === 'FARDO_ALTERADO') {
        await carregarCardapio();
        textoFeedback('O tamanho do fardo mudou. Escolha o fardo novamente.');
      } else if (erro.code === 'TARIFA_ALTERADA') {
        await atualizarTarifa();
        textoFeedback(taxaEntrega === null ? 'Entrega indisponível. Escolha retirada para continuar.' :
          'A taxa mudou. Novo total ' + porId('orderTotal').textContent + '. Toque novamente para confirmar.');
      } else if (erro.code === 'PEDIDO_DESCARTADO') {
        await carregarCardapio();
        textoFeedback('Este pedido foi encerrado. Confira a sacola antes de enviar novamente.');
      } else {
        textoFeedback(['DADOS_INVALIDOS','LIMITE_PEDIDOS'].includes(erro.code) && erro.message
          ? erro.message
          : 'Não consegui confirmar o envio. Toque em Enviar pedido para tentar de novo.');
      }
    } finally {
      preparando = false;
      renderizarCarrinho();
    }
  }

  document.addEventListener('click', evento => {
    const origem = evento.target;
    const filtro = origem.closest('#categories [data-category]');
    if (filtro) {
      categoria = filtro.dataset.category;
      for (const opcao of porId('categories').querySelectorAll('[data-category]')) {
        opcao.setAttribute('aria-pressed', String(opcao === filtro));
      }
      renderizarMenu();
    }
    const produto = origem.closest('[data-product]');
    if (produto) abrirProduto(produto.dataset.product);
    if (origem.closest('[data-close-dialog]')) dialog.close();

    const acao = origem.closest('[data-cart-action]');
    const linha = acao && carrinho.get(acao.closest('[data-cart-key]')?.dataset.cartKey);
    if (preparando || !linha) return;
    if (acao.dataset.cartAction === 'remover' || (acao.dataset.cartAction === 'menos' && linha.quantidade === 1)) {
      carrinho.delete(linha.chave);
    } else if (acao.dataset.cartAction === 'mais') {
      if (!podeMontarSacola() || limiteParaLinha(linha.produto, linha.adicionais, linha.fardo) === 0) return;
      linha.quantidade++;
    } else if (acao.dataset.cartAction === 'menos') linha.quantidade--;
    pedidoAlterado();
    renderizarCarrinho();
    avisarSobreSimulacao();
  });

  porId('menuSearch').addEventListener('input', () => {
    renderizarMenu();
  });
  porId('detailAddons').addEventListener('change', evento => {
    if (adicionaisEscolhidos().length > limiteAdicionais) {
      evento.target.checked = false;
      mostrarToast('Você pode incluir até ' + limiteAdicionais + ' adicionais por item.');
    }
    renderizarQuantidade();
  });
  porId('detailFormato').addEventListener('change', evento => {
    editouDireto = false;
    fardoAberto = evento.target.value === 'fardo' ? produtoAberto.unidadesPorFardo : undefined;
    quantidadeAberta = 1;
    renderizarQuantidade();
  });
  function ajustarDetalhe(delta) {
    if (edicaoDireta()) {
      alterarUnidades(produtoAberto, delta, fardoAberto);
      editouDireto = true;
    } else {
      quantidadeAberta += delta;
      avisarSobreSimulacao();
    }
    renderizarQuantidade();
  }
  porId('detailMinus').addEventListener('click', () => ajustarDetalhe(-1));
  porId('detailPlus').addEventListener('click', () => ajustarDetalhe(1));
  porId('addToCart').addEventListener('click', adicionarAoCarrinho);
  porId('orderMode').addEventListener('change', evento => {
    modalidade = evento.target.value;
    pedidoAlterado();
    renderizarCarrinho();
  });
  porId('sendOrder').addEventListener('click', () => {
    renderizarCarrinho();
    porId('checkout').showModal();
  });
  porId('cancelCheckout').addEventListener('click', () => porId('checkout').close());
  porId('checkout').addEventListener('cancel', e => { if (preparando || tentativa) e.preventDefault(); });
  porId('checkoutForm').addEventListener('submit', e => {
    e.preventDefault();
    if (modalidade) enviarPedido();
  });
  porId('retryMenu').addEventListener('click', carregarCardapio);
  porId('cartVerificarAtendimento').addEventListener('click', revalidarAtendimento);
  porId('mobileCart').addEventListener('click', () =>
    porId('cart').scrollIntoView({ block: 'start', behavior: 'smooth' }));

  async function mostrarAviso() {
    try {
      const aviso = await window.AvisoCatalogo.consultar();
      const horario = window.AvisoCatalogo.horario(aviso);
      avisoDaLoja = { ativo: aviso.ativo, texto: aviso.texto, horario };
      atualizarHorario();
    } catch (_) {
      // O aviso é informativo e a consulta ao cardápio é independente.
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && (emSimulacao() ||
        (validadeAtendimento !== undefined && Date.now() >= validadeAtendimento))) revalidarAtendimento();
  });
  window.addEventListener('pageshow', evento => {
    if (!evento.persisted) return;
    revalidarAtendimento();
    mostrarAviso();
  });
  mostrarAviso();
  renderizarCarrinho();
  carregarCardapio();
})();
