(function (root) {
  'use strict';

  function iniciar({ endpoint, disponivel, token, copiarTexto, produtosCombo }) {
    const obter = id => document.getElementById(id);
    const elemento = (tag, classe, texto) => {
      const node = document.createElement(tag);
      if (classe) node.className = classe;
      if (texto) node.textContent = texto;
      return node;
    };
    const entrada = obter('menuLinkCatalogo');
    const modal = obter('modalLinkCatalogo');
    const abas = [...(modal.querySelectorAll?.('[role=tab]') ?? [])];
    const paineis = abas.map(aba => obter(aba.getAttribute('aria-controls')));
    function selecionarAba(indice) {
      if (abas[indice]?.id==="abaCombos") abrirCombos();
      abas.forEach((aba, i) => {
        const ativa = i === indice;
        aba.setAttribute('aria-selected', String(ativa));
        aba.tabIndex = ativa ? 0 : -1;
        paineis[i].hidden = !ativa;
      });
    }
    abas.forEach((aba, i) => {
      aba.addEventListener('click', () => selecionarAba(i));
      aba.addEventListener('keydown', evento => {
        let indice;
        switch (evento.key) {
          case 'ArrowLeft': indice = (i + abas.length - 1) % abas.length; break;
          case 'ArrowRight': indice = (i + 1) % abas.length; break;
          case 'Home': indice = 0; break;
          case 'End': indice = abas.length - 1; break;
          default: return;
        }
        evento.preventDefault();
        selecionarAba(indice);
        abas[indice].focus();
      });
    });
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

    let abertura=0;
    async function abrirCombos(escolha) {
      const painel=obter('painelCombos');
      const vez=++abertura;
      painel.textContent='Carregando combos…';
      try {
        const {ids,combos,disponiveis}=await api('combos',{});
        if (vez!==abertura || !disponivel()) return;
        const itens=produtosCombo().filter(p=>ids.includes(String(p.id)) && !p.pao && !p.isIng &&
          p.tipoCadastro!=='refeicao' && !Object.keys(p.ingredientes||{}).length &&
          (/^(un|unidades?)$/i.test(p.unidade||p.unid||'') || (!p.unidade&&!p.unid&&p.unidadesPorFardo)));
        const moeda=n=>(n/100).toLocaleString('pt-BR',{style:'currency',currency:'BRL'});
        const lista=elemento('div','combo-lista');
        const novo=elemento('button','btn-fantasma','+ Criar combo');
        novo.type='button';
        const form=elemento('form');
        const titulo=elemento('h4','',combos.length?'Combos cadastrados ('+combos.length+')':'Nenhum combo cadastrado');
        painel.replaceChildren(titulo,lista,novo,form);
        const botoes=new Map();
        for(const c of [...combos].sort((a,b)=>a.nome.localeCompare(b.nome,'pt-BR')||a.id.localeCompare(b.id))){
          const botao=elemento('button','combo-item');
          botao.type='button';
          const foto=elemento('span','combo-foto');
          foto.setAttribute('aria-hidden','true');
          const imagens=c.foto?[c.foto]:c.partes.map(p=>itens.find(i=>String(i.id)===p.id)?.imagem).filter(Boolean);
          for(const src of imagens.slice(0,3)){
            if(typeof src!=='string' || !(/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(src) ||
              (endpoint.startsWith('https://') && src.startsWith(new URL(endpoint).origin+'/storage/v1/object/public/rei-catalogo-fotos/') && /\/[a-f0-9]{64}\.(jpe?g|png|webp)$/.test(src)))) continue;
            const img=elemento('img');
            img.alt=''; img.loading='lazy'; img.src=src;
            foto.append(img);
          }
          if(!foto.childElementCount) foto.textContent='🍔';
          const info=elemento('span');
          const situacao=!c.ativo?'Oculto':!Array.isArray(disponiveis)?'Ativo':disponiveis.includes(c.id)?'Disponível':'Indisponível';
          info.append(elemento('strong','',c.nome),elemento('small','',moeda(c.preco)+' · '+situacao));
          botao.append(foto,info,elemento('b','','Editar'));
          botao.onclick=()=>editar(c.id,true);
          botoes.set(c.id,botao);
          lista.append(botao);
        }
        novo.onclick=()=>editar(null,true);
        function editar(id,focar){
          form.replaceChildren();
          const c=combos.find(x=>x.id===id)||{};
          for(const [chave,botao] of botoes) botao.setAttribute('aria-pressed',String(chave===id));
          form.append(elemento('h4','',c.id?'Editar • '+c.nome:'Novo combo'));
          function campo(rotulo,tipo,valor){
            const l=elemento('label','',rotulo);
            const input=elemento('input');
            input.type=tipo;
            input.value=valor;
            l.append(input);
            form.append(l);
            return input;
          }
          const nome=campo('Nome do combo','text',c.nome||'');
          if(focar) nome.focus();
          nome.maxLength=60;
          nome.required=true;
          const linhas=elemento('div');
          const adicionar=elemento('button','btn-fantasma','+ Produto');
          adicionar.type='button';
          form.append(linhas,adicionar);
          const preco=campo('Preço do combo (R$)','number',c.preco?c.preco/100:'');
          Object.assign(preco,{min:'0.01',max:'5000',step:'0.01',required:true});
          const resumo=elemento('output');
          form.append(resumo);
          const arquivo=campo('Foto própria (opcional)','file','');
          arquivo.accept='image/jpeg,image/png,image/webp';
          const padrao=campo('Usar fotos dos produtos','checkbox','');
          padrao.checked=!c.foto;
          arquivo.onchange=()=>padrao.checked=!arquivo.files.length;
          const ativo=campo('Disponível no cardápio','checkbox','');
          ativo.checked=!!c.ativo;
          const salvar=elemento('button','btn-primario','Salvar combo');
          const status=elemento('p');
          status.setAttribute('role','status');
          form.append(salvar,status);
          function linha(p={}){
            const row=elemento('div','parte-combo');
            const select=elemento('select');
            select.setAttribute('aria-label','Produto');
            select.add(new Option('Escolha o produto',''));
            for(const i of itens) select.add(new Option(i.nome,i.id));
            if(p.id&&!itens.some(i=>String(i.id)===p.id)) select.add(new Option('Indisponível',p.id));
            select.value=p.id||'';
            select.required=true;
            const q=elemento('input');
            Object.assign(q,{type:'number',min:1,max:99,required:true,value:p.q||1});
            q.setAttribute('aria-label','Unidades');
            const tirar=elemento('button','btn-fantasma','−');
            tirar.type='button';
            tirar.setAttribute('aria-label','Remover componente');
            tirar.onclick=()=>{row.remove(); atualizar()};
            row.append(select,q,tirar);
            linhas.append(row);
            atualizar();
          }
          function atualizar(){
            const partes=[...linhas.children].map(row=>({id:row.children[0].value,q:Number(row.children[1].value)}));
            adicionar.disabled=partes.length>=8;
            const valor=Math.round(preco.valueAsNumber*100);
            let custo=0,total=0;
            for(const p of partes){
              const i=itens.find(x=>String(x.id)===p.id);
              if(!i){resumo.textContent='Escolha produtos marcados e vendidos por unidade.';return partes}
              total+=Math.round(i.preco*100)*p.q;
              custo+=Number(i.custo)*100*p.q;
            }
            resumo.textContent='Avulsos '+moeda(total)+' · '+(Number.isFinite(custo)?'Custo '+moeda(custo)+
              (valor?' · Margem bruta '+((valor-custo)*100/valor).toFixed(1)+'%':''):'Custo indisponível')+
              (valor && valor<total?' · Economia '+moeda(total-valor):'');
            return partes;
          }
          adicionar.onclick=()=>linha();
          form.oninput=atualizar;
          (c.partes||[{},{}]).forEach(linha);
          form.onsubmit=async e=>{
            e.preventDefault();
            salvar.disabled=novo.disabled=lista.inert=true;
            try {
              let foto=padrao.checked?'':c.foto||'';
              if(!padrao.checked && arquivo.files.length){
                const img=await createImageBitmap(arquivo.files[0]);
                const canvas=elemento('canvas');
                const escala=Math.min(1,160/Math.max(img.width,img.height));
                canvas.width=Math.max(1,Math.round(img.width*escala));
                canvas.height=Math.max(1,Math.round(img.height*escala));
                canvas.getContext('2d').drawImage(img,0,0,canvas.width,canvas.height);
                img.close();
                for(const qualidade of [.8,.6,.4,.2]){
                  foto=canvas.toDataURL('image/jpeg',qualidade);
                  if(foto.length<=12000) break;
                }
                if(foto.length>12000) throw Error('Escolha uma foto menor.');
              }
              const combo={...c,nome:nome.value,preco:Math.round(preco.valueAsNumber*100),ativo:ativo.checked,partes:atualizar(),foto};
              const salvo=await api('saveCombo',{combo});
              await abrirCombos(salvo.id);
            } catch(err){status.textContent=err.message}
            finally{salvar.disabled=novo.disabled=lista.inert=false}
          };
        }
        editar(escolha,false);
      } catch(err){painel.textContent=err.message}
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
      const rolagem = elemento('div', 'catalogo-rolagem-produtos');
      rolagem.tabIndex = 0;
      rolagem.setAttribute('role', 'region');
      rolagem.setAttribute('aria-label', 'Lista de produtos');
      const lista = elemento('fieldset', 'catalogo-lista-produtos');
      rolagem.append(lista);
      lista.setAttribute('aria-label', 'Produtos disponíveis para incluir');
      const contador = elemento('p');
      contador.setAttribute('aria-live', 'polite');
      const mensagem = elemento('p');
      mensagem.setAttribute('role', 'status');
      const acoes = elemento('div', 'catalogo-acoes');
      const salvar = elemento('button', 'btn-primario', 'Salvar seleção');
      const recarregar = elemento('button', 'btn-fantasma', 'Recarregar seleção');
      salvar.type = recarregar.type = 'button';
      busca.addEventListener('input', desenharProdutos);
      salvar.addEventListener('click', () => consultarSelecao(true));
      recarregar.addEventListener('click', () => consultarSelecao());
      acoes.append(salvar, recarregar);
      const rodape = elemento('div', 'catalogo-rodape-produtos');
      rodape.append(contador, mensagem, acoes);
      painelSelecao.replaceChildren(campoBusca, rolagem, rodape);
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
        const rotulo = elemento('label', 'check-linha catalogo-produto-selecao');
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
        const identidade = elemento('span', 'catalogo-produto-nome');
        identidade.append(elemento('strong', '', produto.nome));
        if (produto.categoria) identidade.append(elemento('small', '', produto.categoria));
        const qtd = produto.quantidadeDisponivel;
        const estoque = qtd === null ? 'Sem controle de estoque' : qtd === undefined ? 'Saldo indisponível'
          : qtd === 0 ? 'Esgotado (0)' : qtd === 1 ? '1 unidade disponível' : `${qtd} unidades disponíveis`;
        rotulo.append(campo, identidade, elemento('span', 'catalogo-produto-estoque', estoque));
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
        const linha = elemento('tr');
        const diaDaSemana = elemento('th');
        diaDaSemana.setAttribute('scope', 'row');
        const label = elemento('label', 'check-linha');
        const aberto = elemento('input');
        aberto.type = 'checkbox';
        label.append(aberto, elemento('span', '', dia));
        diaDaSemana.append(label);
        linha.append(diaDaSemana);
        function campoHora(titulo) {
          const celula = elemento('td');
          const input = elemento('input', 'reg-input');
          input.type = 'time';
          input.required = true;
          input.setAttribute('aria-label', titulo + ' · ' + dia);
          celula.append(input);
          linha.append(celula);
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

    async function configurarRetirada(salvar) {
      const grupo = obter('configRetirada');
      if (!grupo || grupo.disabled || !disponivel()) return;
      grupo.disabled = true;
      const endereco = obter('retiradaEndereco'), maps = obter('retiradaMaps');
      const estado = obter('estadoRetirada');
      estado.textContent = salvar ? 'Salvando…' : 'Consultando…';
      try {
        const local = salvar
          ? await api('setPickup', {local:{endereco:endereco.value, maps:maps.value}})
          : (await api('deliveryQuote', {})).retirada;
        endereco.value = local?.endereco || '';
        maps.value = local?.maps || '';
        estado.textContent = salvar ? 'Localização salva.' : '';
      } catch {
        estado.textContent = salvar ? 'Não foi possível salvar. Confira o endereço e o link do Maps.' : 'Não foi possível consultar a localização.';
      } finally {
        grupo.disabled = false;
      }
    }
    obter('salvarRetirada')?.addEventListener('click', () => configurarRetirada(true));
    obter('verTarifas')?.addEventListener('click', () => {
      if (!disponivel()) return;
      fechar();
      root.abrirModalMotoboy();
    });
    entrada.addEventListener('click', () => {
      if (!disponivel()) return;
      obter('modalMaisMenu').classList.remove('aberto');
      dados = null;
      mensagem.textContent = '';
      selecionarAba(0);
      modal.classList.add('aberto');
      obter('tituloLinkCatalogo').focus();
      return Promise.all([configurarRetirada(false), requisitar('settings'), consultarSelecao(), editarAviso()]);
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
    modal.addEventListener('keydown', evento => {
      if (evento.key !== 'Escape') return;
      evento.preventDefault();
      fechar();
    });
    desenhar();
    return { desenhar };
  }

  root.CatalogoConfigPDV = { iniciar };
})(window);
