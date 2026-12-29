(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CatalogoPedidosPDV = api;
})(typeof globalThis === 'object' ? globalThis : this, function () {
  'use strict';

  const CHAVE_ATENDIMENTO = 'rei_chapa_catalogo_atendimento_v1';
  const TEMPO_ATUALIZACAO = 20000;

  function calcularPreco(base, adicionais) {
    const centavos = valor => Math.round(((Number(valor) || 0) + Number.EPSILON) * 100);
    const baseCentavos = centavos(base);
    const extraCentavos = adicionais.reduce((soma, adicional) =>
      soma + Math.round(centavos(adicional.precoExtra) * adicional.qtd), 0);
    return { base: baseCentavos / 100, extra: extraCentavos / 100, total: (baseCentavos + extraCentavos) / 100 };
  }

  function montarCarrinho(pedido, pdv) {
    const carrinho = {};
    for (const item of pedido.itens) {
      const produto = pdv.buscarProduto(item.produtoId);
      if (!produto) throw new Error(`${item.nome} saiu do cadastro do PDV.`);
      if (!Number.isSafeInteger(item.quantidade) || item.quantidade < 1) {
        throw new Error(`Quantidade inválida para ${produto.nome}.`);
      }
      const receita = pdv.ehRefeicao(produto) ? {} : { ...produto.ingredientes };
      for (const adicional of item.adicionais || []) {
        const id = String(adicional.id).replace(/^ing_/, '');
        const ingrediente = pdv.buscarIngrediente(id);
        if (!ingrediente || pdv.ehRefeicao(produto)) {
          throw new Error(`O adicional ${adicional.nome} está indisponível para ${produto.nome}.`);
        }
        if (item.montagem && Math.round(((Number(ingrediente.precoExtra) || 0) + Number.EPSILON) * 100) !== adicional.preco) {
          throw new Error(`O preço de ${adicional.nome} mudou. Confira o pedido antes de registrar.`);
        }
        receita[id] = (Number(receita[id]) || 0) + 1;
      }
      for (const corte of item.montagem?.reducoes ?? []) {
        receita[corte.id] = Math.max(0, (Number(receita[corte.id]) || 0) - corte.quantidade);
      }
      if (item.montagem) {
        if (Math.round(((Number(produto.preco) || 0) + Number.EPSILON) * 100) !== item.preco) {
          throw new Error(`O preço de ${produto.nome} mudou. Confira o pedido antes de registrar.`);
        }
        const ids = new Set([...Object.keys(receita), ...Object.keys(item.montagem.receita)]);
        if (produto.pao !== item.montagem.pao || [...ids].some(id =>
          Math.abs((Number(receita[id]) || 0) - (item.montagem.receita[id] || 0)) > 1e-8)) {
          throw new Error(`A receita de ${produto.nome} mudou. Confira a montagem antes de registrar.`);
        }
      }
      let chave = pdv.chaveItem(produto.id, produto.pao || null, receita);
      if (item.combo) {
        if (item.fardo || produto.pao || produto.isIng || pdv.ehRefeicao(produto) ||
          Object.keys(receita).length || !Number.isSafeInteger(item.preco) || item.preco<0) {
          throw Error('Confira o cadastro dos componentes do combo.');
        }
        const dados=encodeURIComponent(JSON.stringify(item.combo)).replaceAll("'",'%27');
        chave+='|combo:'+item.preco+':'+dados;
      }
      const fardo = item.fardo ?? 1;
      if (item.fardo !== undefined) {
        if (!Number.isSafeInteger(fardo) || fardo < 2 || !Number.isSafeInteger(item.preco) ||
          item.preco <= 0 || item.preco % fardo !== 0 || produto.pao || produto.isIng ||
          pdv.ehRefeicao(produto) || Object.values(receita).some(qtd => Number(qtd) > 0)) {
          throw new Error(`Confira o cadastro e o formato do fardo de ${produto.nome}.`);
        }
        chave += `|fardo:${fardo}:${item.preco / fardo}`;
      }
      carrinho[chave] = (carrinho[chave] || 0) + item.quantidade * fardo;
    }
    validarSaldo(carrinho, pdv);
    return carrinho;
  }

  function validarSaldo(carrinho, pdv) {
    const uso = { produto: new Map(), pao: new Map(), ingrediente: new Map() };
    function reservar(tipo, item, quantidade) {
      const total = (uso[tipo].get(item.id) || 0) + quantidade;
      uso[tipo].set(item.id, total);
      if (total - (Number(item.estoque) || 0) > 1e-8) {
        throw new Error(`Estoque insuficiente de ${item.nome}. Confira o pedido antes de continuar.`);
      }
    }
    for (const [chave, quantidade] of Object.entries(carrinho)) {
      if (quantidade <= 0) continue;
      const item = pdv.lerItem(chave);
      if (!item) throw new Error('Um item do pedido saiu do cadastro do PDV.');
      if (item.produto.isIng) {
        const ingrediente = pdv.buscarIngrediente(item.produto.ingredienteId);
        if (!ingrediente) throw new Error(`${item.produto.nome} saiu do cadastro de ingredientes.`);
        if (!ingrediente.semEstoque) reservar('ingrediente', ingrediente, quantidade);
      } else if (item.paoId) {
        if (!item.pao) throw new Error(`O pão de ${item.produto.nome} saiu do cadastro.`);
        reservar('pao', item.pao, quantidade);
      } else if (item.produto.pao) {
        throw new Error(`Selecione um pão para ${item.produto.nome}.`);
      } else if (!pdv.ehRefeicao(item.produto) || pdv.usaLoteRefeicao(item.produto)) {
        reservar('produto', item.produto, quantidade);
      }

      for (const [id, consumo] of Object.entries(item.ings)) {
        const ingrediente = pdv.buscarIngrediente(id);
        if (!ingrediente) throw new Error(`Um ingrediente de ${item.produto.nome} saiu do cadastro.`);
        if (!ingrediente.semEstoque) reservar('ingrediente', ingrediente, consumo * quantidade);
      }
    }
  }

  function rotuloReferenciaPublica(ref, incluirData = true) {
    if (!Number.isSafeInteger(ref?.numero) || ref.numero < 1 || !/^\d{4}-\d{2}-\d{2}$/.test(ref.dataOperacional)) return '';
    return 'Pedido #' + ref.numero + (incluirData ? ' · ' + ref.dataOperacional.split('-').reverse().join('/') : '');
  }

  function iniciarPDV(pdv) {
    const doc = document;
    const botao = doc.getElementById('btnPedidosCatalogo');
    const modal = doc.getElementById('modalPedidosCatalogo');
    const lista = doc.getElementById('listaPedidosCatalogo');
    const mensagem = doc.getElementById('statusPedidosCatalogo');
    const detalhesAbertos = new Set();
    const referencia = doc.getElementById('referenciaPedidoCatalogo');
    const limpar = doc.getElementById('btnLimpar');
    const bloqueios = window.navigator.locks;
    let comprador = null;
    let atendimentoEmMemoria = null;
    let atendimento = lerAtendimento();
    let fila = [];
    let anexado = false;
    let carrinhoCompartilhado = {};
    let trabalhando = false;
    let consulta = null;
    let erroDaFila = '';
    let erroAoConcluir = '';
    let soltarAba = null;
    try { window.localStorage.removeItem('rei_chapa_catalogo_acesso_v1'); } catch (_) {}

    function ler(nome) {
      try { return window.localStorage.getItem(nome); }
      catch (_) { return null; }
    }

    function lerAtendimento() {
      if (!bloqueios) return atendimentoEmMemoria;
      try { return JSON.parse(ler(CHAVE_ATENDIMENTO) || 'null'); }
      catch (_) { return null; }
    }

    function guardar(proximo) {
      if (!bloqueios) atendimentoEmMemoria = proximo;
      else if (proximo) window.localStorage.setItem(CHAVE_ATENDIMENTO, JSON.stringify(proximo));
      else window.localStorage.removeItem(CHAVE_ATENDIMENTO);
      atendimento = proximo;
    }

    async function reservarAba() {
      if (soltarAba || !bloqueios) return;
      await new Promise((resolve, reject) => {
        bloqueios.request(CHAVE_ATENDIMENTO, { ifAvailable: true }, lock => {
          if (!lock) {
            reject(new Error('Este aparelho já tem o pedido do cardápio aberto em outra aba.'));
            return;
          }
          return new Promise(liberar => { soltarAba = liberar; resolve(); });
        }).catch(reject);
      });
      atendimento = lerAtendimento();
    }

    function liberarAba() {
      if (soltarAba) soltarAba();
      soltarAba = null;
    }

    async function requisitar(action, dados = {}) {
      const acesso = pdv.disponivel() ? await pdv.token() : '';
      if (!acesso || !pdv.disponivel()) {
        throw Object.assign(new Error('Entre no PDV para acessar os pedidos do cardápio.'), { status: 401 });
      }
      const controle = new AbortController();
      const prazo = setTimeout(() => controle.abort(), 12000);
      let resposta, resultado;
      try {
        resposta = await fetch(pdv.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${acesso}` },
          body: JSON.stringify({ action, ...dados,
            ...(pdv.versaoCombo===1 && ["claim","renew","complete"].includes(action) ? {versaoCombo:1} : {}), ...(['claim', 'renew'].includes(action) ? { versaoMontagem: 1, versaoFardo: 1, ...(pdv.versaoCheckout===1 && pdv.gerente?.() ? {versaoCheckout:1} : {}) } : {}) }),
          cache: 'no-store',
          signal: controle.signal
        });
        resultado = await resposta.json().catch(() => ({}));
      } catch (_) {
        throw new Error('Não consegui conectar à fila do cardápio. Tente novamente.');
      } finally {
        clearTimeout(prazo);
      }
      if (!resposta.ok) {
        const mensagem = resultado.code === 'CONFERIR_REMETENTE' ? 'Abra este pedido como gerente no caixa atualizado.' : resposta.status === 401 ? 'Sua sessão expirou. Entre novamente no PDV.'
          : resposta.status === 403 ? 'Sua sessão do PDV não tem permissão para acessar esta fila.'
          : resultado.message || 'O serviço de pedidos do cardápio está indisponível.';
        const erro = new Error(mensagem);
        erro.code = resultado.code;
        erro.status = resposta.status;
        throw erro;
      }
      return resultado;
    }

    function dadosAtivos() {
      return { id: atendimento.id, claimToken: atendimento.claimToken };
    }

    function temItens(carrinho) {
      return Object.values(carrinho).some(quantidade => quantidade > 0);
    }

    function criarBotao(texto, acao) {
      const botaoAcao = doc.createElement('button');
      botaoAcao.type = 'button';
      botaoAcao.className = 'btn-fantasma';
      botaoAcao.textContent = texto;
      botaoAcao.disabled = trabalhando;
      botaoAcao.addEventListener('click', acao);
      return botaoAcao;
    }

    let historico=null;
    const abrirHistorico=criarBotao('Encerrados e expirados',()=>consultarEncerrados());
    lista.before?.(abrirHistorico);
    async function consultarEncerrados(antes) {
      if (!pdv.disponivel() || !pdv.gerente?.()) return;
      const pagina=historico={};
      desenhar();
      try {
        const resposta=await requisitar('history',{antes});
        if (!Array.isArray(resposta.pedidos)) throw Error();
        pagina.pedidos=resposta.pedidos;
        pagina.mais=resposta.mais;
      } catch (_) { pagina.erro=true; }
      if (pagina===historico) desenhar();
    }

    function mostrarEncerrados() {
      const {pedidos,mais,erro}=historico;
      lista.append(criarBotao('Voltar à fila',()=>{historico=null; desenhar(); return atualizarFila();}));
      mensagem.textContent=erro?'Não foi possível consultar. Confira sua sessão de gerente.':
        !pedidos?'Consultando…':pedidos.length?'Encerrados e expirados • horário de Brasília':'Nenhum pedido encerrado.';
      if (!pedidos) return;
      const data=v=>new Date(v).toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
      for (const p of pedidos) {
        const card=doc.createElement('div');
        card.className='catalogo-pedido-card';
        card.style.overflowWrap='anywhere';
        const titulo=doc.createElement('strong');
        titulo.textContent=(rotuloReferenciaPublica({numero:p.numero,dataOperacional:p.dia})||p.referencia)+' · '+p.situacao;
        const detalhe=doc.createElement('p');
        detalhe.textContent='Entrada '+data(p.criadoEm);
        if (p.autor) detalhe.textContent+=' · Descarte em '+data(p.descartadoEm)+' · Conta '+p.autor;
        else if (p.situacao==='Encerrado') detalhe.textContent+=' · Autoria não registrada';
        card.append(titulo,detalhe);
        lista.append(card);
      }
      if (mais && pedidos.length) lista.append(criarBotao('Mais antigos',()=>consultarEncerrados(pedidos.at(-1).referencia)));
    }

    function desenhar() {
      const disponivel = pdv.disponivel();
      botao.hidden = !disponivel;
      if (!disponivel) {
        modal.classList.remove('aberto');
        fila = [];
        erroDaFila = '';
      }
      const pendentes = fila.filter(pedido => pedido.status === 'pendente').length;
      botao.textContent = pendentes ? `🛍️ Pedidos do cardápio (${pendentes})` : '🛍️ Pedidos do cardápio';
      botao.classList.toggle('catalogo-pendentes', pendentes > 0);
      desenharCarrinho();
      lista.replaceChildren();
      mensagem.textContent = '';
      if (!disponivel || !pdv.gerente?.()) historico=null;
      abrirHistorico.hidden=!disponivel || !pdv.gerente?.() || !!historico;
      if (!disponivel) return;
      if (historico) return mostrarEncerrados();

      mensagem.textContent = erroDaFila || erroAoConcluir || (!atendimento && !fila.length ? 'Nenhum pedido do cardápio na fila.' : '');
      if (atendimento) {
        const atual = doc.createElement('div');
        atual.className = 'catalogo-pedido-card';
        const titulo = doc.createElement('strong');
        titulo.textContent = `${rotuloReferenciaPublica(atendimento.referenciaPublica) || `Pedido ${atendimento.referencia || 'do cardápio'}`} neste aparelho`;
        atual.append(titulo);
        if (atendimento.etapa === 'concluir') {
          atual.append(criarBotao('Sincronizar pedido concluído', sincronizarConclusao));
        } else {
          atual.append(criarBotao('Retomar pedido', () => carregarPedido(atendimento)));
          atual.append(criarBotao('Voltar para a fila', devolver));
        }
        lista.append(atual);
      }
      for (const pedido of fila) {
        if (atendimento?.id === pedido.id) continue;
        const cartao = doc.createElement('details');
        cartao.className = 'catalogo-pedido-card';
        cartao.open = detalhesAbertos.has(pedido.id);
        cartao.addEventListener('toggle', () => {
          if (cartao.open) detalhesAbertos.add(pedido.id);
          else detalhesAbertos.delete(pedido.id);
        });
        const topo = doc.createElement('summary');
        topo.className = 'catalogo-pedido-topo';
        const titulo = doc.createElement('strong');
        titulo.textContent = rotuloReferenciaPublica(pedido.referenciaPublica) || `Pedido ${pedido.referencia}`;
        const total = doc.createElement('p');
        total.className = 'catalogo-pedido-total';
        const valor = doc.createElement('strong');
        valor.textContent = pdv.moeda(pedido.total / 100);
        total.append('Total ', valor);
        topo.append(titulo, total);
        const pendente = pedido.status === 'pendente';
        const status = doc.createElement('p');
        status.className = pendente ? 'catalogo-pedido-status catalogo-pedido-aguardando' : 'catalogo-pedido-status';
        status.textContent = pendente ? 'Aguardando confirmação' : 'Em atendimento';
        topo.append(status);
        cartao.append(topo);
        if (pedido.referenciaPublica) {
          const codigo = doc.createElement('small');
          codigo.textContent = 'Ref. original: ' + pedido.referencia;
          cartao.append(codigo);
        }

        const itens = doc.createElement('ul');
        itens.className = 'catalogo-pedido-itens';
        for (const item of pedido.itens) {
          const linha = doc.createElement('li');
          const quantidade = doc.createElement('strong');
          quantidade.className = 'catalogo-pedido-qtd';
          quantidade.textContent = `${item.quantidade}×`;
          const descricao = doc.createElement('div');
          const nome = doc.createElement('strong');
          nome.textContent = item.combo ? 'Combo '+item.combo.nome+' · '+item.nome : item.nome;
          descricao.append(nome);
          if (item.fardo) {
            const formato = doc.createElement('small');
            formato.textContent = `Fardo de ${item.fardo} unidades`;
            descricao.append(formato);
          }
          const extras = new Map();
          for (const adicional of item.adicionais || []) extras.set(adicional.nome, (extras.get(adicional.nome) || 0) + 1);
          const cortes = (item.montagem?.reducoes ?? []).map(corte =>
            item.montagem.receita[corte.id] ? `−${corte.quantidade} ${corte.nome}` : 'SEM ' + corte.nome);
          const detalhes = [...cortes, ...[...extras].map(([nome, qtd]) => `+${qtd} ${nome}`)];
          if (detalhes.length) {
            const personalizacao = doc.createElement('small');
            personalizacao.textContent = detalhes.map(d => d.toLocaleUpperCase('pt-BR')).join(' · ');
            descricao.append(personalizacao);
          }
          linha.append(quantidade, descricao);
          itens.append(linha);
        }
        cartao.append(itens);

        if (pendente) {
          const acoes = doc.createElement('div');
          acoes.className = 'catalogo-pedido-acoes';
          const confirmar = criarBotao('Confirmar WhatsApp e abrir no PDV', () => {
            if (!window.confirm('Confirme que a mensagem deste pedido chegou no WhatsApp da loja. Depois disso, os itens serão carregados no PDV para você conferir e finalizar.')) return;
            return carregarPedido(pedido);
          });
          confirmar.className = 'btn-primario';
          const descartar = criarBotao('Descartar pedido', async () => {
            if (!window.confirm('Descartar este pedido e liberar o estoque para o cardápio?')) return;
            try {
              await requisitar('discard', { id: pedido.id, ...(pdv.versaoCheckout===1 && pdv.gerente?.() ? {versaoCheckout:1} : {}) });
            } catch (erro) {
              pdv.aviso(erro.message);
            } finally {
              await atualizarFila();
            }
          });
          descartar.className = 'btn-fantasma catalogo-pedido-descartar';
          if (pedido.privado && !pdv.gerente?.()) acoes.textContent='Atendimento pelo gerente.';
          else if (pedido.vencido) {
            acoes.textContent='Expirado • reserva ainda na fila';
            descartar.textContent='Liberar reserva pendente';
            acoes.append(descartar);
          } else acoes.append(confirmar, descartar);
          cartao.append(acoes);
        } else if (pdv.gerente?.() && pedido.claimExpiraEm) {
          cartao.append(criarBotao('Liberar atendimento', async () => {
            if (!window.confirm('Devolver este atendimento à fila? O estoque continuará reservado.')) return;
            try {
              await requisitar('liberarAtendimento', { id: pedido.id, claimExpiraEm: pedido.claimExpiraEm });
            } catch (erro) {
              pdv.aviso(erro.message);
            } finally {
              await atualizarFila();
            }
          }));
        }
        lista.append(cartao);
      }
    }

    async function atualizarFila() {
      if (!pdv.disponivel() || doc.hidden) return;
      if (consulta) return consulta;
      consulta = requisitar('list').then(({ pedidos }) => {
        if (!pdv.disponivel()) return;
        fila = Array.isArray(pedidos) ? pedidos : [];
        erroDaFila = '';
      }).catch(erro => {
        if (!pdv.disponivel()) return;
        fila = [];
        erroDaFila = erro.status === 401 || erro.status === 403
          ? erro.message : 'Não consegui atualizar os pedidos do cardápio. Tente novamente.';
      }).finally(() => { consulta = null; desenhar(); });
      return consulta;
    }

    function desanexar() {
      comprador = null;
      if (anexado) {
        anexado = false;
        pdv.usarCarrinho(carrinhoCompartilhado);
      }
    }

    function encerrar() {
      desanexar();
      guardar(null);
      erroAoConcluir = '';
      liberarAba();
      desenhar();
    }

    async function carregarPedido(pedido) {
      if (trabalhando || pdv.checkoutEmCurso()) return;
      if (atendimento && atendimento.id !== pedido.id) {
        pdv.aviso('Conclua o pedido do cardápio que já está em atendimento neste aparelho.');
        return;
      }
      if (!anexado && temItens(pdv.carrinho())) {
        pdv.aviso('Finalize ou limpe o carrinho atual antes de abrir um pedido do cardápio.');
        return;
      }
      trabalhando = true;
      try {
        await reservarAba();
        if (atendimento && atendimento.id !== pedido.id) throw new Error('Conclua o pedido que já está neste aparelho.');
        if (atendimento?.etapa === 'concluir') throw new Error('Sincronize a conclusão do pedido já gravado no PDV.');
        if (!atendimento) {
          montarCarrinho(pedido, pdv);
          guardar({ id: pedido.id, referencia: pedido.referencia, referenciaPublica: pedido.referenciaPublica, claimToken: crypto.randomUUID(), etapa: 'receber' });
        }
        desenhar();
        const resposta = await requisitar(atendimento.etapa === 'receber' ? 'claim' : 'renew', dadosAtivos());
        if (!pdv.disponivel() || pdv.checkoutEmCurso() || (!anexado && temItens(pdv.carrinho()))) {
          throw new Error('Finalize o carrinho atual antes de retomar o pedido do cardápio.');
        }
        const recebido = resposta.pedido;
        if (recebido?.id !== atendimento.id || recebido.claimToken !== atendimento.claimToken) {
          throw new Error('A fila não confirmou o atendimento deste pedido. Tente retomar.');
        }
        const itens = atendimento.carrinho || montarCarrinho(recebido, pdv);
        const entrega = ['entrega', 'retirada'].includes(recebido.modalidade) && Number.isSafeInteger(recebido.taxaEntrega)
          ? { modalidade: recebido.modalidade, taxaOriginalCentavos: recebido.taxaEntrega, horarioTarifa: recebido.horarioTarifa }
          : null;
        guardar({ ...atendimento, entrega, referencia: recebido.referencia, referenciaPublica: recebido.referenciaPublica, etapa: 'conferir', carrinho: itens });
        if (!anexado) carrinhoCompartilhado = pdv.carrinho();
        comprador = recebido.comprador || null;
        anexado = true;
        pdv.usarCarrinho({ ...itens });
        fechar();
        pdv.abrirCarrinho();
        if (Math.round(pdv.totalCarrinho() * 100) !== recebido.total) {
          pdv.aviso('O total do PDV difere do cardápio. Confira os valores antes de finalizar.');
        } else {
          pdv.aviso(`${rotuloReferenciaPublica(recebido.referenciaPublica) || `Pedido ${recebido.referencia}`} carregado para conferência.`);
        }
      } catch (erro) {
        if (erro.code === 'JA_REGISTRADO' || erro.code === 'PEDIDO_EM_ATENDIMENTO' || erro.status === 404) encerrar();
        pdv.aviso(erro.message || 'Não consegui abrir o pedido do cardápio.');
      } finally {
        trabalhando = false;
        if (!anexado) liberarAba();
        desenhar();
        await atualizarFila();
      }
    }

    async function devolver() {
      if (trabalhando || !atendimento || pdv.checkoutEmCurso() || atendimento.etapa === 'concluir') return;
      if (pdv.pedidoJaSalvo(atendimento.id)) {
        finalizar(atendimento.id);
        return;
      }
      if (!window.confirm('Voltar este pedido para a fila? As alterações feitas no PDV serão descartadas.')) return;
      trabalhando = true;
      desenhar();
      try {
        await reservarAba();
        if (!atendimento || atendimento.etapa === 'concluir') return;
        await requisitar('release', dadosAtivos());
        encerrar();
        pdv.aviso('O pedido voltou para a fila do cardápio.');
      } catch (erro) {
        if (erro.code === 'JA_REGISTRADO' || erro.code === 'PEDIDO_EM_ATENDIMENTO' || erro.status === 404) encerrar();
        pdv.aviso(erro.message || 'Não consegui devolver o pedido para a fila.');
      } finally {
        trabalhando = false;
        if (!anexado) liberarAba();
        desenhar();
        await atualizarFila();
      }
    }

    async function prepararCheckout() {
      if (!anexado || !atendimento) return null;
      if (trabalhando) throw new Error('Aguarde a atualização do pedido do cardápio.');
      if (!pdv.disponivel()) throw new Error('Abra o PDV da loja do cardápio para finalizar este pedido.');
      validarSaldo(pdv.carrinho(), pdv);
      try {
        const { pedido } = await requisitar('renew', dadosAtivos());
        if (pedido.itens?.some(item=>item.combo)) {
          const original=montarCarrinho(pedido,pdv);
          const atual=pdv.carrinho();
          if (Object.keys(original).length!==Object.keys(atual).length ||
              Object.entries(original).some(([k,q])=>atual[k]!==q)) {
            throw new Error('A cesta com combo mudou. Devolva à fila e abra novamente para conferir.');
          }
        }
        if (pedido?.comprador && (!pdv.gerente?.() || !comprador ||
            pedido.comprador.telefone !== comprador.telefone || pedido.comprador.nome !== comprador.nome)) {
          throw new Error('Retome o pedido como gerente e confira o remetente.');
        }
        if (!pedido?.provaPosse) throw new Error('A fila não confirmou a posse deste pedido.');
        return { ...(pedido.comprador ? {exigeConferencia:true} : {}), id: atendimento.id, referencia: atendimento.referencia, referenciaPublica: pedido.referenciaPublica, provaPosse: pedido.provaPosse };
      } catch (erro) {
        if (erro.code === 'JA_REGISTRADO' || erro.code === 'PEDIDO_EM_ATENDIMENTO' || erro.status === 404) {
          encerrar();
          pdv.fecharCheckout();
        }
        throw erro;
      }
    }

    async function sincronizarConclusao() {
      if (!pdv.disponivel() || !atendimento || atendimento.etapa !== 'concluir' || trabalhando) return;
      trabalhando = true;
      try {
        await reservarAba();
        if (atendimento?.etapa !== 'concluir') return;
        await requisitar('complete', dadosAtivos());
        encerrar();
      } catch (erro) {
        if (erro.code === 'JA_REGISTRADO' || erro.status === 404) encerrar();
        else erroAoConcluir = 'Venda salva no PDV. Ainda estou sincronizando a conclusão com a fila do cardápio.';
      } finally {
        trabalhando = false;
        liberarAba();
        desenhar();
        await atualizarFila();
      }
    }

    function finalizar(id) {
      if (!atendimento || atendimento.id !== id) return;
      try { guardar({ ...atendimento, etapa: 'concluir', carrinho: null }); }
      catch (_) { atendimento = { ...atendimento, etapa: 'concluir', carrinho: null }; }
      desanexar();
      desenhar();
      void sincronizarConclusao();
    }

    function atualizarCarrinho(carrinho) {
      desenharCarrinho();
      if (!anexado || !atendimento || pdv.checkoutEmCurso()) return;
      if (JSON.stringify(atendimento.carrinho) === JSON.stringify(carrinho)) return;
      try { guardar({ ...atendimento, carrinho: { ...carrinho } }); }
      catch (_) { pdv.aviso('As alterações no pedido estão abertas apenas nesta tela.'); }
    }

    function capturarCarrinho(carrinho) {
      if (!anexado) return carrinho;
      return carrinhoCompartilhado;
    }

    function desenharCarrinho() {
      referencia.hidden = !anexado || !pdv.disponivel();
      if (!referencia.hidden) referencia.textContent = `Cardápio · ${rotuloReferenciaPublica(atendimento.referenciaPublica) || atendimento.referencia}`;
      limpar.textContent = anexado ? 'Voltar para a fila do cardápio' : 'Limpar';
      if (anexado) limpar.disabled = trabalhando || atendimento.etapa === 'concluir';
    }

    function aplicarCarrinho(remoto, atual) {
      if (!anexado) return remoto;
      carrinhoCompartilhado = remoto;
      return atual;
    }

    function fechar() {
      historico=null;
      lista.replaceChildren();
      modal.classList.remove('aberto');
      botao.focus();
    }

    botao.addEventListener('click', () => {
      if (!pdv.disponivel()) return;
      modal.classList.add('aberto');
      desenhar();
      doc.getElementById('btnFecharPedidosCatalogo').focus();
      void atualizarFila();
    });
    doc.getElementById('btnFecharPedidosCatalogo').addEventListener('click', fechar);
    doc.getElementById('btnAtualizarPedidosCatalogo').addEventListener('click', () => { historico=null; desenhar(); return atualizarFila(); });
    modal.addEventListener('click', evento => { if (evento.target === modal) fechar(); });
    modal.addEventListener('keydown', evento => { if (evento.key === 'Escape') fechar(); });
    window.addEventListener('reiChapaDadosCarregados', () => {
      if (atendimento && pdv.disponivel() && pdv.pedidoJaSalvo(atendimento.id)) finalizar(atendimento.id);
      desenhar();
      void atualizarFila();
    });
    window.addEventListener('online', () => { void sincronizarConclusao(); void atualizarFila(); });
    window.addEventListener('storage', evento => {
      if (!bloqueios || evento.key !== CHAVE_ATENDIMENTO || anexado || trabalhando) return;
      atendimento = lerAtendimento();
      desenhar();
    });
    doc.addEventListener('visibilitychange', atualizarFila);
    window.setInterval(() => { void sincronizarConclusao(); void atualizarFila(); }, TEMPO_ATUALIZACAO);
    desenhar();

    return {
      comprador: () => anexado && pdv.gerente?.() ? comprador : null,
      entrega: () => anexado ? atendimento?.entrega : null,
      taxaRascunho: () => anexado ? atendimento?.taxaRascunho : null,
      guardarTaxa: centavos => {
        if (anexado && atendimento?.entrega && Number.isSafeInteger(centavos)) guardar({ ...atendimento, taxaRascunho: centavos });
      },
      temAtendimento: () => anexado,
      encerrarSeFor(id) { if (atendimento?.id === id) encerrar(); },
      capturarCarrinho,
      aplicarCarrinho,
      prepararCheckout,
      finalizar,
      atualizarCarrinho,
      devolver,
      desenhar
    };
  }

  return { rotuloReferenciaPublica, montarCarrinho, validarSaldo, calcularPreco, iniciarPDV };
});

