(function (root) {
  'use strict';

  async function prepararSessaoPDV(supa, navegador = root) {
    const fragmento = new URLSearchParams(navegador.location.hash.slice(1));
    const tipo = fragmento.get('type');
    const accessToken = fragmento.get('access_token');
    const refreshToken = fragmento.get('refresh_token');
    if (!accessToken && !refreshToken && tipo !== 'invite' && tipo !== 'recovery') return null;

    navegador.history.replaceState(navegador.history.state, '', navegador.location.pathname + navegador.location.search);
    if ((tipo !== 'invite' && tipo !== 'recovery') || !accessToken || !refreshToken) {
      return { tipo: tipo === 'recovery' ? 'recovery' : 'invite', sessaoCriada: false };
    }
    try {
      const { data, error } = await supa.auth.setSession({ access_token: accessToken, refresh_token: refreshToken });
      return { tipo, sessaoCriada: !error && !!data?.session };
    } catch {
      return { tipo, sessaoCriada: false };
    }
  }

  if (typeof module === 'object' && module.exports) module.exports = { prepararSessaoPDV };
  else root.prepararSessaoPDV = prepararSessaoPDV;
})(typeof window === 'undefined' ? globalThis : window);
