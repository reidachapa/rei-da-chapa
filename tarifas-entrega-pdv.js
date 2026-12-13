(function () {
  'use strict';
  const painel = document.getElementById('tarifasEntrega');
  const lista = document.getElementById('listaTarifasEntrega');
  const modelo = document.getElementById('linhaTarifaEntrega');
  const status = document.getElementById('statusTarifasEntrega');
  const salvar = document.getElementById('salvarTarifasEntrega');
  const adicionar = document.getElementById('addTarifaEntrega');
  const recarregar = document.getElementById('lerTarifasEntrega');
  const sugestoes = [
    { inicio:540, fim:1080, centavos:599 }, { inicio:1140, fim:0, centavos:499 },
    { inicio:0, fim:120, centavos:999 }, { inicio:120, fim:240, centavos:1499 },
    { inicio:240, fim:420, centavos:1999 }
  ];
  let revisao;
  let ocupado = false;
  const autorizado = () => lojaAtivaId === 'l1' && souGerente() && window.pdvAuth?.gerenteAtivo();
  const hora = minutos => [Math.floor(minutos / 60), minutos % 60].map(n => String(n).padStart(2,'0')).join(':');
  function minutos(valor) {
    const [h,m] = valor.split(':').map(Number);
    return h*60+m;
  }
  function renumerar() {
    Array.from(lista.children).forEach((linha,i) => { linha.querySelector('legend').textContent = 'Faixa ' + (i+1); });
  }
  function inserir(faixa) {
    const linha = modelo.content.firstElementChild.cloneNode(true);
    const [inicio,fim,valor] = linha.querySelectorAll('input');
    if (faixa) {
      inicio.value = hora(faixa.inicio);
      fim.value = hora(faixa.fim);
      valor.value = (faixa.centavos/100).toFixed(2);
    }
    linha.querySelector('button').addEventListener('click', () => { linha.remove(); renumerar(); });
    lista.append(linha);
    renumerar();
    return inicio;
  }
  function bloquear() {
    lista.querySelectorAll('fieldset').forEach(linha => { linha.disabled = ocupado; });
    salvar.disabled = adicionar.disabled = ocupado || !revisao;
    recarregar.disabled = ocupado;
  }
  async function consultar(gravando=false) {
    if (ocupado || !autorizado()) return;
    const corpo = { action: gravando ? 'setDeliverySettings' : 'deliverySettings' };
    if (gravando) {
      corpo.revisao = revisao;
      corpo.faixas = [];
      for (const linha of lista.children) {
        const [inicio,fim,valor] = linha.querySelectorAll('input');
        if (![inicio,fim,valor].every(input => input.reportValidity())) return;
        corpo.faixas.push({inicio:minutos(inicio.value),fim:minutos(fim.value),centavos:Math.round(valor.valueAsNumber*100)});
      }
    }
    ocupado = true;
    bloquear();
    status.textContent = gravando ? 'Salvando tarifas…' : 'Consultando tarifas…';
    try {
      const token = await window.pdvAuth.tokenGerente();
      if (!token || !autorizado()) throw Error('Entre como gerente para gerenciar tarifas.');
      const resposta = await fetch(SUPABASE_URL+'/functions/v1/rei-catalogo-pedidos',{
        method:'POST',cache:'no-store',credentials:'omit',signal:AbortSignal.timeout(12000),
        headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:JSON.stringify(corpo)
      });
      const cfg = await resposta.json();
      if (!resposta.ok) {
        if (cfg.code === 'TARIFAS_DESATUALIZADAS') revisao = null;
        throw Error(cfg.message || 'Não foi possível consultar as tarifas.');
      }
      if (!autorizado()) return;
      revisao = cfg.revisao;
      lista.replaceChildren();
      (cfg.configurada ? cfg.faixas : sugestoes).forEach(inserir);
      status.textContent = !cfg.configurada ? 'Sugestões ainda inativas. Salve para habilitar a entrega nessas faixas.'
        : gravando ? 'Tarifas salvas.' : 'Tarifas cadastradas.';
    } catch (erro) {
      status.textContent = erro.message || 'Falha de conexão. Recarregue as tarifas.';
    } finally {
      ocupado = false;
      bloquear();
    }
  }
  adicionar.onclick = () => inserir().focus();
  recarregar.onclick = () => consultar();
  salvar.onclick = () => consultar(true);
  painel.addEventListener('toggle',() => { if (painel.open && !revisao) consultar(); });
  window.tarifasEntregaPDV = { abrir() {
    painel.hidden = !autorizado();
    painel.open = false;
    revisao = null;
    lista.replaceChildren();
    status.textContent = '';
    bloquear();
  } };
})();
