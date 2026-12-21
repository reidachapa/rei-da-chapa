(() => {
  'use strict';
  const el = id => document.getElementById(id);
  const periodo = el('periodoBackup'), exclusao = el('exclusaoBackup');
  const inicio = el('periodoInicio'), fim = el('periodoFim');
  const frase = el('exclusaoFrase'), confirmar = el('exclusaoFinal');
  let mes, lojaExclusao;
  const dois = valor => String(valor).padStart(2, '0');
  const dataTexto = dia => dia.split('-').reverse().join('/');

  function diaLoja(valor, semHorario = false) {
    const dia = DatasPedido.diaBrasil(valor);
    const hora = DatasPedido.horaBrasil(valor);
    if (!dia || !hora || semHorario || hora >= '06:30') return dia;
    const anterior = new Date(dia + 'T12:00:00Z');
    anterior.setUTCDate(anterior.getUTCDate() - 1);
    return anterior.toISOString().slice(0, 10);
  }

  function mostrarDatas() {
    const data = new Date(mes + '-01T12:00:00Z');
    el('periodoMes').textContent = data.toLocaleDateString('pt-BR', {month:'long', year:'numeric', timeZone:'UTC'});
    for (const [controle, rotulo, propriedade] of [[inicio, 'periodoDe', '--ini'], [fim, 'periodoAte', '--fim']]) {
      const texto = dataTexto(mes + '-' + dois(controle.value));
      el(rotulo).textContent = texto;
      controle.setAttribute('aria-valuetext', texto);
      controle.parentElement.style.setProperty(propriedade, (controle.value - 1) * 100 / (controle.max - 1) + '%');
    }
  }

  function selecionarMes(novoMes, dia) {
    mes = novoMes;
    const [ano, numero] = mes.split('-').map(Number);
    inicio.max = fim.max = new Date(Date.UTC(ano, numero, 0)).getUTCDate();
    inicio.value = dia || 1;
    fim.value = dia || fim.max;
    mostrarDatas();
  }

  function hoje() {
    const dia = diaLoja(new Date());
    selecionarMes(dia.slice(0, 7), Number(dia.slice(8)));
  }

  function exportar() {
    if (!souGerente()) return toast('🔒 Só o gerente pode exportar os relatórios');
    const de = mes + '-' + dois(inicio.value), ate = mes + '-' + dois(fim.value);
    const vendas = [], compras = [], pagamentos = [];
    const noPeriodo = dia => dia >= de && dia <= ate;
    const valor = 'Valor (R$)', total = 'Total (R$)';
    const tituloDia = 'Dia da loja';
    for (const venda of historico) {
      if (!venda) continue;
      const dia = diaLoja(venda.finalizadoEm || venda.data, venda.horarioInformado === false);
      const numero = venda.numeroHistorico || venda.numero || '';
      if (noPeriodo(dia)) vendas.push({[tituloDia]:dia, Pedido:numero, [total]:excelNumero(venda.total)});
      for (const parcela of CaixaMensal.recebimentos(venda, valorDevidoPedido, true)) {
        const diaPago = diaLoja(parcela.data, venda.horarioInformado === false && parcela.data !== venda.pagoEm);
        if (!noPeriodo(diaPago)) continue;
        const partes = {};
        CaixaMensal.repartir(parcela.valor, parcela.pagamentos, partes);
        for (const [metodo, centavos] of Object.entries(partes)) {
          pagamentos.push({[tituloDia]:diaPago, Movimento:'Recebimento de venda', Pedido:numero,
            Forma:PAGAMENTO_LABEL[metodo]?.txt || 'Não informada', [valor]:centavos / 100});
        }
      }
    }
    for (const nota of despesas) {
      if (!nota || (nota.tipoRegistro === 'despesa' && nota.notaCompraId != null)) continue;
      const data = nota.data || nota.criadoEm;
      const dia = diaLoja(data), compra = despesaEhCompraExcel(nota);
      const quantia = excelNumero(nota.valor ?? nota.total ?? nota.valorTotal);
      if (compra && noPeriodo(dia)) compras.push({[tituloDia]:dia, Situação:nota.status === 'pendente' ? 'A pagar' : 'Paga', [total]:quantia});
      const diaPago = diaLoja(nota.pagoEm || data);
      if (nota.status !== 'pendente' && noPeriodo(diaPago)) pagamentos.push({[tituloDia]:diaPago,
        Movimento:compra ? 'Pagamento de compra' : 'Pagamento de despesa',
        Forma:({banco:'Banco', dinheiro:'Dinheiro'})[nota.origemPagamento] || 'Não informada', [valor]:quantia});
    }
    const usos = (window.usosEmpresa?.() || []).filter(u => noPeriodo(diaLoja(u.data)));
    gravarExcel([
      ...(usos.length ? [window.abaUsoEmpresa(usos)] : []),
      {name:'Vendas', headers:[tituloDia, 'Pedido', total], rows:vendas},
      {name:'Compras', headers:[tituloDia, 'Situação', total], rows:compras},
      {name:'Pagamentos', headers:[tituloDia, 'Movimento', 'Pedido', 'Forma', valor], rows:pagamentos}
    ], 'rei-da-chapa-' + de + '_a_' + ate + '.xlsx');
    periodo.close();
  }

  el('btnExcelPeriodo').onclick = () => {
    if (!souGerente()) return toast('🔒 Só o gerente pode exportar os relatórios');
    hoje();
    periodo.showModal();
  };
  el('periodoAnterior').onclick = () => selecionarMes(CaixaMensal.outroMes(mes, -1));
  el('periodoSeguinte').onclick = () => selecionarMes(CaixaMensal.outroMes(mes, 1));
  el('periodoHoje').onclick = hoje;
  el('periodoInteiro').onclick = () => selecionarMes(mes);
  inicio.oninput = () => { inicio.value = Math.min(+inicio.value, +fim.value); mostrarDatas(); };
  fim.oninput = () => { fim.value = Math.max(+inicio.value, +fim.value); mostrarDatas(); };
  el('periodoCancelar').onclick = () => periodo.close();
  el('periodoBaixar').onclick = () => {
    try { exportar(); } catch (erro) { console.error(erro); toast('Não foi possível gerar o Excel.'); }
  };

  function limparConfirmacao() {
    frase.value = '';
    confirmar.disabled = true;
  }
  el('btnLimparTudo').onclick = () => {
    if (!souGerente()) return toast('🔒 Só o gerente pode apagar os dados');
    limparConfirmacao();
    lojaExclusao = lojaAtivaId;
    exclusao.showModal();
    el('exclusaoCancelar').focus();
  };
  exclusao.onclose = limparConfirmacao;
  el('exclusaoCancelar').onclick = () => exclusao.close();
  frase.oninput = () => { confirmar.disabled = frase.value !== 'APAGAR TUDO'; };
  exclusao.addEventListener('keydown', evento => {
    if (evento.key === 'Enter' && evento.target !== el('exclusaoCancelar')) {
      evento.preventDefault();
      evento.stopPropagation();
    }
  });
  confirmar.onclick = () => {
    if (!exclusao.open || !souGerente() || lojaExclusao !== lojaAtivaId || frase.value !== 'APAGAR TUDO') return;
    limparConfirmacao();
    exclusao.close();
    apagarDadosDaLoja();
  };
})();
