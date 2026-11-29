(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.DatasPedido = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const diaEmMs = 86400000;
  const formatoHora = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
  const formatoData = /^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2})(?::([0-5]\d)(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/i;
  const calendario = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  });

  function inicioDiaUtc(dia) {
    if (typeof dia !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dia) || dia.startsWith('0000')) return NaN;
    const instante = Date.parse(dia + 'T00:00:00.000Z');
    return Number.isFinite(instante) && new Date(instante).toISOString().slice(0, 10) === dia ? instante : NaN;
  }

  function partesBrasil(instante) {
    if (!Number.isFinite(instante)) return null;
    const data = new Date(instante);
    if (!Number.isFinite(data.getTime())) return null;
    const campos = Object.fromEntries(calendario.formatToParts(data).map(({ type, value }) => [type, value]));
    const milissegundos = String(data.getUTCMilliseconds()).padStart(3, '0');
    return {
      dia: campos.year.padStart(4, '0') + '-' + campos.month + '-' + campos.day,
      hora: campos.hour + ':' + campos.minute + ':' + campos.second + '.' + milissegundos,
    };
  }

  function interpretarHorarioBrasil(dia, hora) {
    const horario = Date.parse(dia + 'T' + hora + 'Z');
    // Testa o deslocamento dos dois lados para lidar com a troca de horário
    // de verão. Se a hora existiu duas vezes, usa a primeira ocorrência.
    let escolhido = Infinity;
    for (const amostra of [horario - diaEmMs, horario + diaEmMs]) {
      const local = partesBrasil(amostra);
      if (!local) continue;
      const deslocamento = Date.parse(local.dia + 'T' + local.hora + 'Z') - amostra;
      const candidato = horario - deslocamento;
      const conferir = partesBrasil(candidato);
      if (conferir && conferir.dia === dia && conferir.hora === hora) escolhido = Math.min(escolhido, candidato);
    }
    return Number.isFinite(escolhido) ? escolhido : NaN;
  }

  function decompor(valor) {
    if (Object.prototype.toString.call(valor) === '[object Date]') return partesBrasil(valor.getTime());
    if (typeof valor === 'number') return partesBrasil(valor);
    const campos = typeof valor === 'string' && formatoData.exec(valor);
    if (!campos || !Number.isFinite(inicioDiaUtc(campos[1]))) return null;
    const [, dia, horaMinuto, segundo = '00', fracao = '.000', fuso] = campos;
    if (!horaMinuto) return { dia, hora: '' };
    if (!formatoHora.test(horaMinuto)) return null;
    const hora = horaMinuto + ':' + segundo + fracao.padEnd(4, '0').slice(0, 4);
    return partesBrasil(fuso ? Date.parse(dia + 'T' + hora + fuso) : interpretarHorarioBrasil(dia, hora));
  }

  function diaBrasil(valor) {
    return decompor(valor)?.dia || '';
  }

  function horaBrasil(valor) {
    return decompor(valor)?.hora.slice(0, 5) || '';
  }

  function validarDia(dia, agora) {
    const inicio = inicioDiaUtc(dia);
    if (!Number.isFinite(inicio)) throw new RangeError('Informe uma data válida para a venda.');
    const hoje = diaBrasil(agora === undefined ? Date.now() : agora);
    if (!hoje) throw new RangeError('Não foi possível identificar a data de hoje.');
    if (dia > hoje) throw new RangeError('A data da venda não pode estar no futuro.');
    return inicio;
  }

  function criarIso(dia, hora) {
    const instante = interpretarHorarioBrasil(dia, hora);
    if (!Number.isFinite(instante)) throw new RangeError('Esse horário não existe na data selecionada.');
    return new Date(instante).toISOString();
  }

  function criarData(dia, hora, agora) {
    validarDia(dia, agora);
    if (typeof hora !== 'string' || !formatoHora.test(hora)) throw new RangeError('Informe um horário válido para a venda.');
    return criarIso(dia, hora + ':00.000');
  }

  function alterarDia(pedido, dia, agora) {
    const inicio = validarDia(dia, agora);
    const finalizacao = pedido?.finalizadoEm ? decompor(pedido.finalizadoEm) : null;
    const criacao = decompor(pedido?.data || pedido?.finalizadoEm);
    if (!criacao || (pedido.finalizadoEm && !finalizacao)) throw new RangeError('O pedido não tem uma data válida.');
    const diaOriginal = (finalizacao || criacao).dia;
    if (diaOriginal === dia) return null;
    const deslocamento = inicio - inicioDiaUtc(diaOriginal);

    function mover(partes) {
      const novoDia = new Date(inicioDiaUtc(partes.dia) + deslocamento).toISOString().slice(0, 10);
      return partes.hora ? criarIso(novoDia, partes.hora) : novoDia;
    }
    const alteracoes = { data: mover(criacao) };
    if (finalizacao) alteracoes.finalizadoEm = mover(finalizacao);
    return alteracoes;
  }

  return { diaBrasil, horaBrasil, criarData, alterarDia };
});
