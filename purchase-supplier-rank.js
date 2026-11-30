(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.RankingFornecedoresCompra = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const compararNomes = new Intl.Collator('pt-BR', { sensitivity: 'base', numeric: true }).compare;

  function valorEmCentavos(valor) {
    const normalizado = typeof valor === 'string' && valor.includes(',')
      ? valor.trim().replace(/\./g, '').replace(',', '.')
      : valor;
    const numero = Number(normalizado);
    if (!Number.isFinite(numero)) return 0;
    const centavos = Math.abs(numero) * 100;
    return Math.sign(numero) * Math.round(centavos + centavos * Number.EPSILON);
  }

  function calcular(notas) {
    const porFornecedor = new Map();
    let quantidadeNotas = 0;
    let totalCentavos = 0;

    for (const nota of Array.isArray(notas) ? notas : []) {
      if (!nota || nota.tipoRegistro === 'despesa') continue;
      const nome = String(nota.fornecedor || '').trim().replace(/\s+/g, ' ');
      const chave = nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');
      const fornecedor = porFornecedor.get(chave) || {
        nome: nome || 'Sem fornecedor',
        quantidadeNotas: 0,
        totalCentavos: 0,
      };
      const valor = valorEmCentavos(nota.valor);
      fornecedor.quantidadeNotas++;
      fornecedor.totalCentavos += valor;
      porFornecedor.set(chave, fornecedor);
      quantidadeNotas++;
      totalCentavos += valor;
    }

    const fornecedores = Array.from(porFornecedor.values()).sort((a, b) =>
      b.totalCentavos - a.totalCentavos || b.quantidadeNotas - a.quantidadeNotas || compararNomes(a.nome, b.nome)
    );
    return { quantidadeNotas, totalCentavos, fornecedores };
  }

  return { calcular };
});
