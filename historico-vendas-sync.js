(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HistoricoVendasSync = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const TAMANHO_PAGINA = 200;
  const TENTATIVAS = 3;

  function objeto(valor) {
    return valor !== null && typeof valor === 'object' && !Array.isArray(valor);
  }

  function clonar(valor) {
    return JSON.parse(JSON.stringify(valor));
  }

  function congelar(valor) {
    if (valor && typeof valor === 'object') {
      Object.values(valor).forEach(congelar);
      Object.freeze(valor);
    }
    return valor;
  }

  function idTexto(valor, nome) {
    if (typeof valor === 'string' && valor.trim()) return valor;
    if (Number.isSafeInteger(valor)) return String(valor);
    throw new Error('Falta um identificador válido de ' + nome + ' no histórico de vendas.');
  }

  function numeroRevisao(valor) {
    if (typeof valor === 'string' && /^\d+$/.test(valor)) valor = Number(valor);
    if (!Number.isSafeInteger(valor) || valor < 0) throw new Error('Revisão inválida do histórico de vendas.');
    return valor;
  }

  function lojasDoEstado(dados) {
    if (!objeto(dados) || !objeto(dados.porLoja)) throw new Error('As lojas do histórico de vendas não foram encontradas.');
    return dados.porLoja;
  }

  function hidratarEstado(linha, cache) {
    const dados = clonar(linha.dados);
    for (const [loja, estado] of Object.entries(lojasDoEstado(dados))) {
      if (!objeto(estado)) throw new Error('Dados incompletos de uma loja no histórico de vendas.');
      const vendas = cache.porLoja[loja];
      estado.historico = vendas ? Object.keys(vendas).sort().map(id => clonar(vendas[id])) : [];
    }
    return { ...linha, dados };
  }

  async function lerPaginas(supa, revisao, anterior) {
    const porLoja = Object.assign(Object.create(null), anterior && anterior.porLoja);
    const lojasEditadas = new Set();
    const registros = new Set();
    let lojaCursor = null, pedidoCursor = null;

    for (;;) {
      const resposta = await supa.rpc('rei_vendas_historico_pagina', {
        p_revisao: revisao,
        p_depois: anterior ? anterior.revisao : 0,
        p_loja_cursor: lojaCursor,
        p_pedido_cursor: pedidoCursor,
        p_limite: TAMANHO_PAGINA,
      });
      if (resposta.error) throw resposta.error;
      const pagina = resposta.data;
      if (!Array.isArray(pagina) || pagina.length > TAMANHO_PAGINA) throw new Error('Página inválida do histórico de vendas.');

      for (const registro of pagina) {
        if (!objeto(registro)) throw new Error('Registro inválido do histórico de vendas.');
        const loja = idTexto(registro.loja_id, 'loja'), pedido = idTexto(registro.pedido_id, 'pedido');
        const chave = JSON.stringify([loja, pedido]);
        if (registros.has(chave)) throw new Error('O Supabase retornou um pedido duplicado no histórico de vendas.');
        registros.add(chave);
        const venda = registro.dados;
        if (venda !== null && (!objeto(venda) || idTexto(venda.id, 'pedido') !== pedido)) {
          throw new Error('O identificador do pedido não corresponde ao histórico de vendas.');
        }
        if (!lojasEditadas.has(loja)) {
          porLoja[loja] = Object.assign(Object.create(null), porLoja[loja]);
          lojasEditadas.add(loja);
        }
        if (venda === null) delete porLoja[loja][pedido];
        else porLoja[loja][pedido] = congelar(clonar(venda));
        lojaCursor = loja;
        pedidoCursor = pedido;
      }
      if (pagina.length < TAMANHO_PAGINA) break;
    }

    for (const loja of lojasEditadas) Object.freeze(porLoja[loja]);
    return Object.freeze({ revisao, porLoja: Object.freeze(porLoja) });
  }

  async function lerEstado(supa, cache = null) {
    for (let i = 0; i < TENTATIVAS; i++) {
      try {
        const { data, error } = await supa.from('estado').select('*').eq('id', 'atual').maybeSingle();
        if (error) throw error;
        if (!data || data.rei_historico_revisao == null) return { data, error: null, cache: null };
        const revisao = numeroRevisao(data.rei_historico_revisao);
        const anterior = cache && cache.revisao <= revisao ? cache : null;
        const proximo = anterior && anterior.revisao === revisao ? anterior : await lerPaginas(supa, revisao, anterior);
        return { data: hidratarEstado(data, proximo), error: null, cache: proximo };
      } catch (error) {
        if (String(error && error.code) !== '40001' || i + 1 === TENTATIVAS) {
          return { data: null, error, cache };
        }
      }
    }
  }

  function indexarVendas(dados) {
    const lojas = new Map();
    for (const [id, estado] of Object.entries(lojasDoEstado(dados))) {
      const loja = idTexto(id, 'loja');
      if (!objeto(estado) || !Array.isArray(estado.historico)) {
        throw new Error('Histórico incompleto na loja ' + loja + '. A gravação foi interrompida.');
      }
      const vendas = new Map();
      for (const venda of estado.historico) {
        const pedido = idTexto(venda && venda.id, 'pedido');
        if (vendas.has(pedido)) throw new Error('Há um pedido duplicado no histórico da loja ' + loja + '.');
        vendas.set(pedido, venda);
      }
      lojas.set(loja, vendas);
    }
    return lojas;
  }

  function igual(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) || Array.isArray(b)) {
      return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((valor, i) => igual(valor, b[i]));
    }
    const chavesA = Object.keys(a).filter(chave => a[chave] !== undefined);
    const chavesB = Object.keys(b).filter(chave => b[chave] !== undefined);
    return chavesA.length === chavesB.length && chavesA.every(chave =>
      Object.prototype.hasOwnProperty.call(b, chave) && igual(a[chave], b[chave]));
  }

  function prepararGravacao(dadosBase, dadosGravados) {
    const antigas = dadosBase == null ? new Map() : indexarVendas(dadosBase);
    const novas = indexarVendas(dadosGravados);
    const alteracoes = [];
    for (const [loja, vendas] of novas) {
      const anteriores = antigas.get(loja);
      for (const [pedido, venda] of vendas) {
        if (!anteriores || !igual(anteriores.get(pedido), venda)) {
          alteracoes.push({ loja_id: loja, pedido_id: pedido, dados: clonar(venda) });
        }
      }
    }
    for (const [loja, vendas] of antigas) {
      const atuais = novas.get(loja);
      for (const pedido of vendas.keys()) {
        if (!atuais || !atuais.has(pedido)) alteracoes.push({ loja_id: loja, pedido_id: pedido, dados: null });
      }
    }
    const porLoja = Object.fromEntries(Object.entries(dadosGravados.porLoja)
      .map(([id, loja]) => [id, { ...loja, historico: [] }]));
    return { dados: clonar({ ...dadosGravados, porLoja }), alteracoes };
  }

  function confirmarGravacao(cache, revisaoConfirmada, alteracoes) {
    if (!cache || !alteracoes?.length) return cache;
    try {
      const revisao = numeroRevisao(revisaoConfirmada);
      if (revisao !== cache.revisao + 1) return cache;
      const porLoja = Object.assign(Object.create(null), cache.porLoja);
      const lojasCopiadas = new Set();
      for (const registro of alteracoes) {
        const loja = idTexto(registro.loja_id, 'loja');
        const pedido = idTexto(registro.pedido_id, 'pedido');
        const venda = registro.dados;
        if (venda !== null && (!objeto(venda) || idTexto(venda.id, 'pedido') !== pedido)) return cache;
        if (!lojasCopiadas.has(loja)) {
          porLoja[loja] = Object.assign(Object.create(null), porLoja[loja]);
          lojasCopiadas.add(loja);
        }
        if (venda === null) delete porLoja[loja][pedido];
        else porLoja[loja][pedido] = congelar(clonar(venda));
      }
      for (const loja of lojasCopiadas) Object.freeze(porLoja[loja]);
      return Object.freeze({ revisao, porLoja: Object.freeze(porLoja) });
    } catch (_) {
      return cache;
    }
  }

  return { lerEstado, prepararGravacao, confirmarGravacao };
});
