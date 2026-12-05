const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const realtime = html.slice(html.indexOf('function assinarRealtime()'), html.indexOf('function garantirPaesMinimos()'));

function abrirAparelho(ler) {
  const tarefas = [], avisos = [];
  let receber, situacao;
  const canal = {
    on(_tipo, _filtro, callback) { receber = callback; return this; },
    subscribe(callback) { situacao = callback; return this; },
  };
  const ctx = vm.createContext({
    window: { __authPermitido: true }, supa: { channel: () => canal },
    geracaoSessaoRealtime: 0, estadoLocalSujo: false, salvandoRemoto: false,
    revisaoLocal: 0, ultimaAtualizacao: 'antes', lojaAtivaId: 'l1', atualizacoesProprias: new Set(),
    console: { warn() {} }, toast: aviso => avisos.push(aviso),
    setTimeout(callback) { tarefas.push(callback); return tarefas.length; },
    baixarDoServidor: opcoes => ler(ctx, opcoes),
  });
  vm.runInContext(realtime + '\nassinarRealtime();', ctx);
  return { ctx, tarefas, avisos, receber, situacao, async executar() {
    tarefas.shift()();
    await new Promise(resolve => setImmediate(resolve));
  } };
}

test('evento truncado agrupa duas alterações e reconsulta a versão salva', async () => {
  let leituras = 0;
  const h = abrirAparelho(async (ctx, opcoes) => {
    leituras++;
    assert.ok(opcoes.verificarSessao());
    ctx.ultimaAtualizacao = 'nova-2';
    return { ok: true };
  });
  h.receber({ new: { atualizado_em: 'nova-1' } });
  h.receber({ new: { atualizado_em: 'nova-2' } });
  assert.equal(h.tarefas.length, 1);
  await h.executar();
  assert.equal(leituras, 1);
  assert.deepEqual(h.avisos, ['🔄 Sincronizado']);
});

test('uma gravação local iniciada durante a leitura impede aplicação e preserva a consulta pendente', async () => {
  let liberar;
  const h = abrirAparelho(async (ctx, opcoes) => {
    await new Promise(resolve => { liberar = resolve; });
    if (!opcoes.verificarSessao()) return { ok: false, etapa: 'sessao' };
    ctx.ultimaAtualizacao = 'nova';
    return { ok: true };
  });
  h.situacao('SUBSCRIBED');
  h.tarefas.shift()();
  h.ctx.estadoLocalSujo = true;
  h.ctx.revisaoLocal++;
  liberar();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.ctx.ultimaAtualizacao, 'antes');
  assert.equal(h.tarefas.length, 1);
  await h.executar();
  assert.equal(h.tarefas.length, 1);
});
