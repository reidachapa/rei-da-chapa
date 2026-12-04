const assert = require('node:assert/strict');
const { test } = require('node:test');
const { criar } = require('../pdv-auth.js');

function cenario({ online = true, exigido = true, salvo = false } = {}) {
  const autorizado = { user: { id: 'gerente', email: 'interno@example.invalid' }, access_token: 'token-atual' };
  let sessao = salvo ? autorizado : null;
  let verificado = salvo;
  let login = 0;
  let bloqueios = 0;
  let saiu = false;
  const telas = [];
  const aberturas = [];
  const auth = {
    async getSession() { return { data: { session: sessao } }; },
    async signInWithPassword() { login++; sessao = autorizado; return {}; },
    async signOut() { return { error: new Error('rede indisponível') }; },
    onAuthStateChange() {},
    mfa: {
      async listFactors() { return { data: { totp: [], all: [] } }; },
      async enroll() { return { data: { id: 'fator', totp: { secret: 'temporario' } } }; },
      async challengeAndVerify({ code }) {
        verificado = code === '123456';
        return verificado ? {} : { error: { code: 'invalido' } };
      },
    },
  };
  const pdv = criar({
    cliente: { auth, async rpc(nome) {
      assert.equal(nome, 'rei_pdv_sessao');
      if (!online) return { error: new Error('sem rede') };
      return { data: { exigido, perfil: sessao ? 'gerente' : null, verificado } };
    } },
    liberar(situacao) { aberturas.push(situacao); },
    bloquear() { bloqueios++; },
    mostrar(tela) { telas.push(tela); },
    adotado() { return salvo; },
    adotar() {},
    limparSessaoLocal() { saiu = true; sessao = null; },
  });
  return { pdv, telas, aberturas, login: () => login, saiu: () => saiu, bloqueios: () => bloqueios };
}

test('o primeiro acesso exige código do autenticador e só depois libera dados e token', async () => {
  const { pdv, telas, aberturas } = cenario();
  await pdv.atualizar();
  assert.equal(telas.at(-1).etapa, 'login');
  await pdv.entrar('interno@example.invalid', 'senha temporária de teste');
  assert.equal(telas.at(-1).etapa, 'mfa-configurar');
  assert.equal(await pdv.token(), '');
  await pdv.configurar();
  assert.equal(telas.at(-1).etapa, 'mfa-codigo');
  await pdv.confirmarCodigo('111111');
  assert.equal(aberturas.length, 0);
  await pdv.confirmarCodigo('123456');
  assert.equal(aberturas.length, 1);
  assert.equal(pdv.perfil(), 'gerente');
  assert.equal(await pdv.token(), 'token-atual');
  assert(!JSON.stringify(telas).includes('@'));
});

test('uma sessão já verificada reabre sem senha e saída revoga o acesso local até sem rede', async () => {
  const { pdv, aberturas, telas, login, saiu, bloqueios } = cenario({ salvo: true });
  await pdv.atualizar();
  assert.equal(aberturas.length, 1);
  assert.equal(login(), 0);
  await pdv.sair();
  assert.equal(pdv.sessaoAtiva(), false);
  assert.equal(await pdv.token(), '');
  assert.equal(telas.at(-1).etapa, 'login');
  assert(saiu() && bloqueios() > 0);
});

test('um servidor indisponível jamais abre o modo legado por conta própria', async () => {
  const { pdv, aberturas, telas } = cenario({ online: false, exigido: false });
  await pdv.atualizar();
  assert.equal(aberturas.length, 0);
  assert.equal(telas.at(-1).etapa, 'falha');
});
