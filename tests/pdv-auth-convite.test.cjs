const assert = require('node:assert/strict');
const { test } = require('node:test');
const { prepararSessaoPDV } = require('../pdv-auth-convite.js');

function navegador(hash, substituir) {
  return { location: { pathname: '/rei-da-chapa/', search: '', hash }, history: { state: null, replaceState: substituir } };
}

test('retira o fragmento antes de abrir a sessão do convite e não retorna dados da conta', async () => {
  const chamadas = [];
  const supa = { auth: { async setSession(tokens) {
    chamadas.push(tokens);
    return { data: { session: { user: { email: 'teste@example.invalid' } } } };
  } } };
  const origem = navegador('#type=invite&access_token=abc&refresh_token=def', (_state, _title, url) => chamadas.push(url));
  assert.deepEqual(await prepararSessaoPDV(supa, origem), { tipo: 'invite', sessaoCriada: true });
  assert.deepEqual(chamadas, ['/rei-da-chapa/', { access_token: 'abc', refresh_token: 'def' }]);
});

test('limpa links incompletos sem chamar Auth e preserva a âncora da página', async () => {
  let limpo = 0;
  assert.deepEqual(await prepararSessaoPDV({}, navegador('#type=recovery&access_token=abc', () => limpo++)),
    { tipo: 'recovery', sessaoCriada: false });
  assert.equal(await prepararSessaoPDV({}, navegador('#pdv', () => limpo++)), null);
  assert.equal(limpo, 1);
});

test('oculta detalhes de autenticação quando a sessão do convite é recusada', async () => {
  const supa = { auth: { async setSession() { throw new Error('erro que pode conter dados privados'); } } };
  const origem = navegador('#type=invite&access_token=abc&refresh_token=def', () => {});
  assert.deepEqual(await prepararSessaoPDV(supa, origem), { tipo: 'invite', sessaoCriada: false });
});
