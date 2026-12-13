(function (root) {
  'use strict';

  function iniciar({ endpoint, disponivel, token, copiarTexto }) {
    const obter = id => document.getElementById(id);
    const elemento = (tag, classe, texto) => {
      const node = document.createElement(tag);
      if (classe) node.className = classe;
      if (texto) node.textContent = texto;
      return node;
    };
    const entrada = obter('menuLinkCatalogo');
    const modal = obter('modalLinkCatalogo');
    const status = obter('statusLinkCatalogo');
    const mensagem = obter('mensagemLinkCatalogo');
    const campo = obter('campoLinkCatalogo');
    const link = obter('inpLinkCatalogo');
    const vitrine = obter('abrirVitrineCatalogo');
    const copiar = obter('btnCopiarLinkCatalogo');
    const alternar = obter('btnAlternarLinkCatalogo');
    const atualizar = obter('btnAtualizarLinkCatalogo');
    const painelSelecao = obter('listaSelecaoCatalogo');
    const controles = painelSelecao ? criarControlesSelecao() : null;
    const ordem = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true });
    const filtroMarcados = Symbol('marcados');
    let dados = null;
    let carregando = false;
    let selecao = null;
    let marcados = new Set();
    let carregandoSelecao = false;
    let conflito = false;
    try { root.localStorage.removeItem('rei_chapa_catalogo_gerente_v1'); } catch (_) {}

    function desenhar() {
      const autorizado = disponivel();
      entrada.hidden = !autorizado;
      if (!autorizado) {
        modal.classList.remove('aberto');
        dados = null;
        mensagem.textContent = '';
        selecao = null;
        marcados.clear();
        conflito = false;
        if (controles) {
          controles.busca.value = '';
          controles.filtro = '';
          controles.botoesCategoria = [];
          controles.categoria.replaceChildren();
          controles.mensagem.textContent = '';
        }
      }
      campo.hidden = !dados?.url;
      const url = dados?.url || '';
      if (link.value !== url) link.value = url;
      if (vitrine) {
        if (url) vitrine.href = url;
        else vitrine.removeAttribute('href');
      }
      alternar.hidden = !dados || (!dados.url && !dados.ativo);
      alternar.textContent = dados?.ativo ? 'Pausar catálogo' : 'Ativar catálogo';
      atualizar.hidden = !autorizado;
      alternar.disabled = atualizar.disabled = copiar.disabled = carregando;
      status.dataset.ativo = String(!!dados?.ativo);
      if (carregando) status.textContent = 'Consultando situação…';
      else if (dados) status.textContent = dados.ativo ? 'Catálogo ativo' : 'Catálogo pausado';
      else status.textContent = 'Situação indisponível';
      desenharSelecao();
    }

    function validarDados(resposta) {
      if (typeof resposta?.ativo !== 'boolean') throw new Error('O serviço não informou a situação do catálogo.');
      let url = null;
      if (typeof resposta.url === 'string') {
        const endereco = new URL(resposta.url);
        if (endereco.protocol !== 'https:' || endereco.username || endereco.password) throw new Error('O endereço informado para o catálogo não é válido.');
        url = endereco.href;
      }
      return { ativo: resposta.ativo, url };
    }

    async function api(action, propriedades) {
      const controle = new AbortController();
      const prazo = root.setTimeout(() => controle.abort(), 12000);
      try {
        const acesso = await token();
        if (!acesso || !disponivel()) throw new Error('Entre no PDV como gerente para acessar o catálogo.');
        const resposta = await root.fetch(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acesso}` },
          body: JSON.stringify({ action, ...propriedades }),
          cache: 'no-store',
          credentials: 'omit',
          signal: controle.signal
        });
        const resultado = await resposta.json().catch(() => null);
        if (!resposta.ok) {
          const texto = resposta.status === 401 ? 'Sua sessão expirou. Entre novamente no PDV.'
            : resposta.status === 403 ? 'A configuração do catálogo precisa do acesso de gerente no PDV.'
            : resultado?.message || 'Não consegui atualizar o catálogo. Tente novamente.';
          throw Object.assign(new Error(texto), { status: resposta.status, code: resultado?.code });
        }
        return resultado;
      } finally {
        root.clearTimeout(prazo);
      }
    }

    function mensagemErro(erro) {
      return erro instanceof TypeError || erro.name === 'AbortError'
        ? 'Sem resposta do servidor. Confira a conexão e tente novamente.' : erro.message;
    }

    async function requisitar(action, propriedades) {
      if (carregando || !disponivel()) return;
      carregando = true;
      mensagem.textContent = '';
      desenhar();
      try {
        const resultado = await api(action, propriedades);
        if (!disponivel()) return;
        dados = validarDados(resultado);
        if (action === 'setActive') mensagem.textContent = dados.ativo
          ? 'Os clientes podem pedir durante o horário de atendimento.'
          : 'Pedidos pausados. Os produtos continuam visíveis e os pedidos já recebidos continuam na fila.';
        else if (!dados.url) mensagem.textContent = 'O endereço público do catálogo ainda precisa ser configurado no servidor.';
      } catch (erro) {
        dados = null;
        if (disponivel()) mensagem.textContent = mensagemErro(erro);
      } finally {
        carregando = false;
        desenhar();
      }
    }

    function criarControlesSelecao() {
      const orientacao = elemento('p', '', 'Marque os produtos que os clientes poderão pedir e salve a seleção.');
      const campoBusca = elemento('div', 'campo');
      const rotulo = elemento('label', '', 'Buscar produto');
      const busca = elemento('input');
      busca.type = 'search';
      busca.placeholder = 'Nome ou categoria';
      rotulo.append(busca);
      const categoria = elemento('div', 'categorias-selecao-catalogo');
      categoria.setAttribute('role', 'group');
      categoria.setAttribute('aria-label', 'Filtrar por categoria');
      campoBusca.append(rotulo, categoria);
      const lista = elemento('fieldset');
      lista.setAttribute('aria-label', 'Produtos disponíveis para incluir');
      lista.style.maxHeight = '36vh';
      lista.style.overflowY = 'auto';
      lista.style.minWidth = '0';
      const contador = elemento('p');
      contador.setAttribute('aria-live', 'polite');
      const mensagem = elemento('p');
      mensagem.setAttribute('role', 'status');
      const acoes = elemento('div', 'modal-acoes');
      const salvar = elemento('button', 'btn-primario', 'Salvar seleção');
      const recarregar = elemento('button', 'btn-fantasma', 'Recarregar seleção');
      salvar.type = recarregar.type = 'button';
      busca.addEventListener('input', desenharProdutos);
      salvar.addEventListener('click', () => consultarSelecao(true));
      recarregar.addEventListener('click', () => consultarSelecao());
      acoes.append(salvar, recarregar);
      painelSelecao.replaceChildren(orientacao, campoBusca, lista, contador, mensagem, acoes);
      return { busca, categoria, filtro: '', botoesCategoria: [], lista, contador, mensagem, salvar, recarregar };
    }

    function textoBusca(texto) {
      return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR').trim();
    }

    function desenharProdutos() {
      controles.lista.replaceChildren();
      if (!selecao) return;
      const termo = textoBusca(controles.busca.value);
      const filtro = controles.filtro;
      const produtos = selecao.produtos.filter(produto => (filtro === filtroMarcados ? marcados.has(produto.id) : !filtro || produto.categoria === filtro) &&
        textoBusca(`${produto.nome} ${produto.categoria}`).includes(termo));
      if (!produtos.length) controles.lista.append(elemento('p', '', termo || filtro ? 'Nenhum produto encontrado.' : 'Nenhum produto para selecionar.'));
      for (const produto of produtos) {
        const rotulo = elemento('label', 'check-linha');
        const campo = elemento('input');
        campo.type = 'checkbox';
        campo.value = produto.id;
        campo.checked = marcados.has(produto.id);
        campo.disabled = !campo.checked && produto.quantidadeDisponivel === 0;
        campo.addEventListener('change', () => {
          if (campo.checked) marcados.add(produto.id);
          else marcados.delete(produto.id);
          campo.disabled = !campo.checked && produto.quantidadeDisponivel === 0;
          if (filtro === filtroMarcados && !campo.checked) {
            desenharProdutos();
            (controles.lista.querySelector?.('input') || controles.botoesCategoria[0]).focus();
          }
          desenharContagem();
        });
        const descricao = produto.categoria ? `${produto.nome} · ${produto.categoria}` : produto.nome;
        const qtd = produto.quantidadeDisponivel;
        const estoque = qtd === null ? 'Sem controle de estoque' : qtd === undefined ? 'Saldo indisponível'
          : qtd === 0 ? 'Esgotado (0)' : qtd === 1 ? '1 unidade disponível' : `${qtd} unidades disponíveis`;
        rotulo.append(campo, elemento('span', '', descricao + ' · ' + estoque));
        controles.lista.append(rotulo);
      }
    }

    function selecaoAlterada() {
      return !!selecao && (selecao.ids.length !== marcados.size || selecao.ids.some(id => !marcados.has(id)));
    }

    function desenharContagem() {
      controles.contador.hidden = !selecao;
      controles.contador.textContent = marcados.size === 1 ? '1 produto selecionado' : `${marcados.size} produtos selecionados`;
      controles.salvar.disabled = carregandoSelecao || conflito || !selecaoAlterada();
    }

    function desenharSelecao() {
      if (!controles) return;
      controles.lista.disabled = controles.busca.disabled = carregandoSelecao || !selecao;
      controles.categoria.hidden = !selecao;
      controles.botoesCategoria.forEach(botao => { botao.disabled = carregandoSelecao; });
      controles.recarregar.disabled = carregandoSelecao;
      desenharContagem();
      desenharProdutos();
    }

    function validarSelecao(resposta) {
      const revisao = resposta?.revisao;
      const revisaoValida = (typeof revisao === 'string' && revisao.length > 0) || Number.isSafeInteger(revisao);
      if (!Array.isArray(resposta?.ids) || !Array.isArray(resposta.produtos) || !revisaoValida) {
        throw new Error('O serviço não informou a seleção do catálogo.');
      }
      const produtos = resposta.produtos.filter(p => typeof p?.id === 'string' && p.id && typeof p.nome === 'string' && p.nome)
        .map(p => ({ id: p.id, nome: p.nome, quantidadeDisponivel: p.quantidadeDisponivel, categoria: typeof p.categoria === 'string' ? p.categoria : '' }))
        .sort((a, b) => ordem.compare(a.nome, b.nome));
      const candidatos = new Set(produtos.map(produto => produto.id));
      const ids = Array.from(new Set(resposta.ids.filter(id => candidatos.has(id))));
      return { ids, revisao, produtos };
    }

    async function consultarSelecao(salvar = false) {
      if (!controles || carregandoSelecao || !disponivel() || (salvar && (conflito || !selecaoAlterada()))) return;
      const propriedades = salvar ? { ids: [...marcados].sort(), revisao: selecao.revisao } : undefined;
      carregandoSelecao = true;
      controles.mensagem.textContent = salvar ? 'Salvando seleção…' : 'Carregando produtos…';
      desenharSelecao();
      try {
        const resultado = await api(salvar ? 'setSelection' : 'selection', propriedades);
        if (!disponivel()) return;
        selecao = validarSelecao(resultado);
        const categorias = [...new Set(selecao.produtos.map(produto => produto.categoria).filter(Boolean))].sort(ordem.compare);
        if (controles.filtro !== filtroMarcados && !categorias.includes(controles.filtro)) controles.filtro = '';
        controles.botoesCategoria = [filtroMarcados, '', ...categorias].map(categoria => {
          const botao = elemento('button', '', categoria === filtroMarcados ? 'Marcados' : categoria || 'Tudo');
          botao.type = 'button';

          botao.setAttribute('aria-pressed', String(categoria === controles.filtro));
          botao.addEventListener('click', () => {
            controles.filtro = categoria;
            controles.botoesCategoria.forEach(item => item.setAttribute('aria-pressed', String(item === botao)));
            desenharProdutos();
          });
          return botao;
        });
        controles.categoria.replaceChildren(...controles.botoesCategoria);
        marcados = new Set(selecao.ids);
        conflito = false;
        controles.mensagem.textContent = salvar ? 'Seleção salva.' : '';
      } catch (erro) {
        if (!disponivel()) return;
        if (salvar && erro.status === 409) {
          conflito = true;
          controles.mensagem.textContent = erro.code === 'ESTOQUE_ALTERADO' ? erro.message : 'A seleção mudou em outro aparelho. Recarregue a seleção atual e marque de novo os produtos.';
        } else controles.mensagem.textContent = mensagemErro(erro);
      } finally {
        carregandoSelecao = false;
        desenharSelecao();
      }
    }

    const formAviso = document.querySelector?.('#formAvisoCatalogo');
    let revisaoAviso;
    let consultaAviso = 0;
    const turnos = [];
    if (formAviso) {
      for (const dia of root.AvisoCatalogo.dias) {
        const linha = elemento('div', 'turno-catalogo');
        const label = elemento('label', 'check-linha');
        const aberto = elemento('input');
        aberto.type = 'checkbox';
        label.append(aberto, elemento('span', '', dia));
        linha.append(label);
        function campoHora(titulo) {
          const rotulo = elemento('label', 'campo', titulo);
          const input = elemento('input');
          input.type = 'time';
          input.required = true;
          input.setAttribute('aria-label', titulo + ' · ' + dia);
          rotulo.append(input);
          linha.append(rotulo);
          return input;
        }
        const inicio = campoHora('Abertura');
        const fim = campoHora('Fim');
        function atualizar() { inicio.disabled = fim.disabled = !aberto.checked; }
        aberto.addEventListener('change', atualizar);
        turnos.push({ aberto, inicio, fim, atualizar });
        obter('diasAviso').append(linha);
      }
      formAviso.addEventListener('submit', evento => {
        evento.preventDefault();
        editarAviso(true);
      });
    }

    async function editarAviso(salvar = false) {
      if (!formAviso || !disponivel()) return;
      const campos = formAviso.elements;
      const painel = formAviso.querySelector('fieldset');
      const feedback = formAviso.querySelector('[role=status]');
      const consulta = ++consultaAviso;
      let valores;
      if (salvar) {
        if (!revisaoAviso || painel.disabled) return;
        const horarios_semanais = turnos.map(({ aberto, inicio, fim }) =>
          aberto.checked ? inicio.value + '-' + fim.value : 'fechado');
        valores = { horarios_semanais, ativo: campos.ativo.checked, texto: campos.texto.value.trim() };
        if (!valores.texto || turnos.some(({ aberto, inicio, fim }) =>
            aberto.checked && (!inicio.value || !fim.value || inicio.value === fim.value))) {
          feedback.textContent = 'Informe a mensagem e horários diferentes para cada dia aberto.';
          return;
        }
      } else revisaoAviso = null;
      painel.disabled = true;
      feedback.textContent = salvar ? 'Salvando…' : 'Carregando aviso…';
      try {
        const acesso = await token();
        if (!acesso || !disponivel()) throw new Error('Entre como gerente para editar o aviso.');
        const aviso = await root.AvisoCatalogo.consultar({ acesso, anterior: revisaoAviso, valores });
        if (consulta !== consultaAviso || !disponivel()) return;
        revisaoAviso = aviso.revisao;
        campos.ativo.checked = aviso.ativo;
        campos.texto.value = aviso.texto;
        root.AvisoCatalogo.semana(aviso).forEach((turno, i) => {
          const { aberto, inicio, fim, atualizar } = turnos[i];
          aberto.checked = turno !== 'fechado';
          [inicio.value, fim.value] = aberto.checked ? turno.split('-') : [aviso.inicio, aviso.fim];
          atualizar();
        });
        feedback.textContent = salvar ? 'Aviso e horário salvos.' : '';
      } catch (erro) {
        if (consulta === consultaAviso) feedback.textContent = mensagemErro(erro);
      } finally {
        if (consulta === consultaAviso) painel.disabled = !disponivel() || !revisaoAviso;
      }
    }

    function fechar() {
      modal.classList.remove('aberto');
      obter('btnMaisMenu').focus();
    }

    entrada.addEventListener('click', () => {
      if (!disponivel()) return;
      obter('modalMaisMenu').classList.remove('aberto');
      dados = null;
      mensagem.textContent = '';
      modal.classList.add('aberto');
      obter('tituloLinkCatalogo').focus();
      return Promise.all([requisitar('settings'), consultarSelecao(), editarAviso()]);
    });
    atualizar.addEventListener('click', () => requisitar('settings'));
    alternar.addEventListener('click', () => {
      if (dados && (dados.url || dados.ativo)) return requisitar('setActive', { ativo: !dados.ativo });
    });
    copiar.addEventListener('click', async () => {
      if (!disponivel() || !dados?.url || carregando) return;
      if (await copiarTexto(dados.url)) mensagem.textContent = 'Link copiado.';
      else {
        link.focus();
        link.select();
        mensagem.textContent = 'Link selecionado. Use a opção Copiar do aparelho.';
      }
    });
    obter('btnFecharLinkCatalogo').addEventListener('click', fechar);
    modal.addEventListener('click', evento => { if (evento.target === modal) fechar(); });
    modal.addEventListener('keydown', evento => { if (evento.key === 'Escape') fechar(); });
    desenhar();
    return { desenhar };
  }

  root.CatalogoConfigPDV = { iniciar };
})(window);
