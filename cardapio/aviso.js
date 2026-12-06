(function () {
  'use strict';
  const endpoint = 'https://etzbidgbyntiidtsarln.supabase.co/rest/v1/rei_catalogo_aviso';
  const publica = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImV0emJpZGdieW50aWlkdHNhcmxuIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTA3Mzc0ODEsImV4cCI6MjEwNjMxMzQ4MX0.HlDpYLJQymY3ELHciWDGbIKHEuztT78SVlByXZrdaC0';
  const dias = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];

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

  function semana(aviso) {
    if (aviso.horarios_semanais) return aviso.horarios_semanais;
    return dias.map((_, i) => aviso.dias & (1 << ((i + 1) % 7))
      ? aviso.inicio + '-' + aviso.fim : 'fechado');
  }

  function horario(aviso) {
    const grupos = new Map();
    semana(aviso).forEach((turno, i) => {
      if (!grupos.has(turno)) grupos.set(turno, []);
      grupos.get(turno).push(dias[i]);
    });
    return [...grupos].map(([turno, nomes]) => {
      const rotulo = nomes.length === 7 ? 'Todos os dias' : nomes.join(', ');
      if (turno === 'fechado') return rotulo + ' · Fechado';
      const [inicio, fim] = turno.split('-');
      const formatar = hora => hora.replace(/:00$/, 'h').replace(':', 'h');
      return rotulo + ' · ' + formatar(inicio) + ' às ' + formatar(fim) +
        (fim < inicio ? ' do dia seguinte' : '');
    }).join('\n');
  }
  window.AvisoCatalogo = { consultar, horario, dias, semana };
})();
