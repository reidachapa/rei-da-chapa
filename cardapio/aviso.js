(function () {
  'use strict';
  const endpoint = 'https://etzbidgbyntiidtsarln.supabase.co/rest/v1/rei_catalogo_aviso';
  const publica = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0emJpZGdieW50aWlkdHNhcmxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA3Mzc0ODEsImV4cCI6MjEwNjMxMzQ4MX0.HlDpYLJQymY3ELHciWDGbIKHEuztT78SVlByXZrdaC0';
  const dias = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

  async function consultar({ acesso, anterior, valores } = {}) {
    const headers = { apikey: publica, Authorization: 'Bearer ' + (acesso || publica) };
    const url = new URL(endpoint);
    url.searchParams.set('unico', 'eq.true');
    const opcoes = { headers, cache: 'no-store', signal: AbortSignal.timeout(12000) };
    if (valores) {
      url.searchParams.set('revisao', 'eq.' + anterior);
      headers.Prefer = 'return=representation';
      headers['Content-Type'] = 'application/json';
      opcoes.method = 'PATCH';
      opcoes.body = JSON.stringify({ ...valores, revisao: crypto.randomUUID() });
    }
    const resposta = await fetch(url, opcoes);
    if (!resposta.ok) throw new Error('Não foi possível consultar ou salvar o aviso. Verifique a conexão e o acesso de gerente.');
    const [aviso] = await resposta.json();
    if (!aviso) throw new Error('A configuração mudou ou o acesso expirou. Reabra o catálogo no PDV.');
    return aviso;
  }

  function horario(aviso) {
    const formatar = hora => hora.replace(/:00$/, 'h').replace(':', 'h');
    const semana = aviso.dias === 127 ? 'Todos os dias' : dias.filter((_, i) => aviso.dias & (1 << i)).join(', ');
    return semana + ' · ' + formatar(aviso.inicio) + ' às ' + formatar(aviso.fim) +
      (aviso.fim < aviso.inicio ? ' do dia seguinte' : '');
  }
  window.AvisoCatalogo = { consultar, horario, dias };
})();
