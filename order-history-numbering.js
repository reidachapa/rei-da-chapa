(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.NumerosHistorico = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function numeroValido(valor) {
    const numero = typeof valor === 'string' && /^\d+$/.test(valor.trim()) ? Number(valor) : valor;
    return Number.isSafeInteger(numero) && numero > 0 ? numero : 0;
  }

  function idPedido(pedido) {
    const id = pedido?.id;
    if (typeof id === 'string' && id.trim()) return id;
    return Number.isFinite(id) ? String(id) : '';
  }

  function dataParaOrdenar(valor) {
    if (Number.isFinite(valor)) return valor;
    if (typeof valor !== 'string') return Infinity;
    const texto = valor.trim();
    const horarioSemFuso = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?$/.test(texto);
    const data = Date.parse(horarioSemFuso ? texto + '-03:00' : texto);
    return Number.isFinite(data) ? data : Infinity;
  }

  function prever(loja) {
    const historico = Array.isArray(loja?.historico) ? loja.historico : [];
    const pedidos = historico.map(pedido => ({
      id: idPedido(pedido),
      data: dataParaOrdenar(pedido?.finalizadoEm || pedido?.data),
      numero: numeroValido(pedido?.numeroHistorico),
    })).filter(pedido => pedido.id);
    pedidos.sort((a, b) => (a.data - b.data) || (a.id < b.id ? -1 : a.id > b.id ? 1 : a.numero - b.numero));

    const numeros = new Map();
    const usados = new Set();
    let ultimo = numeroValido(loja?.contadores?.historico);
    for (const { id, numero } of pedidos) {
      ultimo = Math.max(ultimo, numero);
      if (numero && !usados.has(numero) && !numeros.has(id)) {
        numeros.set(id, numero);
        usados.add(numero);
      }
    }
    for (const { id } of pedidos) {
      if (numeros.has(id)) continue;
      if (!Number.isSafeInteger(ultimo + 1)) throw new RangeError('A numeração do histórico atingiu o limite.');
      numeros.set(id, ++ultimo);
    }
    return { numeros, ultimo };
  }

  function aplicar(loja) {
    const { numeros, ultimo } = prever(loja);
    let mudou = false;
    for (const pedido of Array.isArray(loja?.historico) ? loja.historico : []) {
      const numero = numeros.get(idPedido(pedido));
      if (!numero || pedido.numeroHistorico === numero) continue;
      pedido.numeroHistorico = numero;
      mudou = true;
    }
    if (ultimo > 0 && loja.contadores?.historico !== ultimo) {
      if (!loja.contadores || typeof loja.contadores !== 'object' || Array.isArray(loja.contadores)) loja.contadores = {};
      loja.contadores.historico = ultimo;
      mudou = true;
    }
    return mudou;
  }

  function numerosExibidos(loja) {
    const ordem = Array.from(prever(loja).numeros);
    ordem.sort((a, b) => a[1] - b[1]);
    return new Map(ordem.map(([id], indice) => [id, indice + 1]));
  }

  return { prever, aplicar, numerosExibidos };
});
