const assert = require('node:assert/strict');
const { test } = require('node:test');
const { criar } = require('../pdv-auth.js');

function cenario({ online = true, exigido = true, salvo = false, expiraEmSegundos = 0, renovarAoLer = true } = {}) {
  const autorizado = {
    user: { id: 'gerente', email: 'interno@example.invalid' },
    access_token: 'token-atual',
    ...(expiraEmSegundos ? { expires_at: Math.floor(Date.now() / 1000) + expiraEmSegundos } : {}),
  };
  let sessao = salvo ? autorizado : null;
  let verificado = salvo;
  let login = 0;
  let renovacoes = 0;
  let chamadasMfa = 0;
  let bloqueios = 0;
  let saiu = false;
  const telas = [];
  const aberturas = [];
  const auth = {
    async getSession() {
      if (renovarAoLer && sessao?.expires_at && sessao.expires_at * 1000 <= Date.now()) {
        sessao = { ...sessao, access_token: 'token-renovado', expires_at: Math.floor(Date.now() / 1000) + 3600 };
      }
      return { data: { session: sessao } };
    },
    async refreshSession() {
      renovacoes++;
      sessao = { ...sessao, access_token: 'token-renovado', expires_at: Math.floor(Date.now() / 1000) + 3600 };
      return { data: { session: sessao }, error: null };
    },
    async signInWithPassword() { login++; sessao = autorizado; verificado = true; return {}; },
    async signOut() { return { error: new Error('rede indisponível') }; },
    onAuthStateChange() {},
    mfa: {
      async listFactors() { chamadasMfa++; return { data: { totp: [], all: [] } }; },
      async enroll() { chamadasMfa++; return { data: { id: 'fator', totp: { secret: 'temporario' } } }; },
      async challengeAndVerify({ code }) {
        chamadasMfa++;
        verificado = code === '123456';
        return verificado ? {} : { error: { code: 'invalido' } };
      },
    },
  };
  const pdv = criar({
    cliente: { auth, async rpc(nome) {
      assert.equal(nome, 'rei_pdv_sessao');
      if (!online) return { error: new Error('sem rede') };
      return { data: { exigido, perfil: sessao ? 'gerente' : null, verificado: !!sessao && verificado } };
    } },
    liberar(situacao) { aberturas.push(situacao); },
    bloquear() { bloqueios++; },
    mostrar(tela) { telas.push(tela); },
    adotado() { return salvo; },
    adotar() {},
    limparSessaoLocal() { saiu = true; sessao = null; },
  });
  return { pdv, telas, aberturas, login: () => login, saiu: () => saiu, bloqueios: () => bloqueios, chamadasMfa: () => chamadasMfa, renovacoes: () => renovacoes };
}

test('a primeira entrada com e-mail e senha libera o PDV sem exigir segundo fator', async () => {
  const { pdv, telas, aberturas, chamadasMfa } = cenario();
  await pdv.atualizar();
  assert.equal(telas.at(-1).etapa, 'login');
  await pdv.entrar('interno@example.invalid', 'senha temporária de teste');
  assert.equal(aberturas.length, 1);
  assert.equal(pdv.perfil(), 'gerente');
  assert.equal(await pdv.token(), 'token-atual');
  assert.equal(chamadasMfa(), 0);
});

test('a renovação automática do token não abre a tela de login de novo', async () => {
  const { pdv, telas, aberturas, renovacoes } = cenario({ expiraEmSegundos: 1, renovarAoLer: false });
  await pdv.atualizar();
  await pdv.entrar('interno@example.invalid', 'senha temporária de teste');
  const loginsAntesDaRenovacao = telas.filter(tela => tela.etapa === 'login').length;
  try {
    await new Promise(resolve => setTimeout(resolve, 1200));
    assert.equal(telas.filter(tela => tela.etapa === 'login').length, loginsAntesDaRenovacao);
    assert.equal(aberturas.length, 2);
    assert.equal(renovacoes(), 1);
    assert.equal(await pdv.token(), 'token-renovado');
  } finally {
    await pdv.sair();
  }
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

