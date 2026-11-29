const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const { diaBrasil, horaBrasil, criarData, alterarDia } = require('../order-dates.js');

const agora = new Date('2026-11-29T01:15:00Z');

test('dia e hora exibem a data do pedido em São Paulo, inclusive na virada de mês UTC', () => {
  assert.equal(diaBrasil('2026-11-01T02:45:12.300Z'), '2026-10-31');
  assert.equal(horaBrasil(new Date('2026-11-01T02:45:12.300Z')), '23:45');
  assert.equal(diaBrasil('2026-11-01'), '2026-11-01');
  assert.equal(horaBrasil('2026-11-01T23:45'), '23:45');
  assert.equal(horaBrasil('2026-11-01T23:45:02-03:00'), '23:45');
  assert.equal(horaBrasil('2026-11-01'), '');
});

test('formatadores devolvem vazio para texto inválido, dia impossível e Date inválida', () => {
  for (const invalido of [null, '', 'amanhã', '2026-02-29', '2026-04-31T23:40Z', '2026-01-02T24:00', new Date(NaN)]) {
    assert.equal(diaBrasil(invalido), '');
    assert.equal(horaBrasil(invalido), '');
  }
});

test('cria data ISO no fuso do negócio e valida o dia futuro pela data local', () => {
  assert.equal(criarData('2026-10-31', '23:45', agora), '2026-11-01T02:45:00.000Z');
  assert.equal(criarData('2026-11-28', '23:59', agora), '2026-11-29T02:59:00.000Z');
  assert.throws(() => criarData('2026-11-29', '00:00', agora), /futur/);
  assert.equal(criarData('2024-02-29', '00:05', agora), '2024-02-29T03:05:00.000Z');
});

test('criação recusa campos faltantes e formatos ou valores inválidos', () => {
  for (const [dia, hora] of [['', '10:00'], ['2026-02-29', '10:00'], ['2026-02-01', ''], ['2026-02-01', '3:00'], ['2026-02-01', '23:60'], ['2026-02-01', '24:00'], ['2026-02-01', '10:00Z']]) {
    assert.throws(() => criarData(dia, hora, agora), RangeError);
  }
});

test('converte horário de verão histórico e recusa uma hora que pulou no relógio', () => {
  assert.equal(criarData('2018-12-01', '12:00', agora), '2018-12-01T14:00:00.000Z');
  assert.equal(horaBrasil('2018-12-01T14:00:00.000Z'), '12:00');
  assert.throws(() => criarData('2018-11-04', '00:30', agora), RangeError);
  const repetida = criarData('2019-02-16', '23:30', agora);
  assert.equal(diaBrasil(repetida), '2019-02-16');
  assert.equal(horaBrasil(repetida), '23:30');
});

test('realoca a data do histórico preservando horários e o cruzamento da meia-noite', () => {
  const pedido = Object.freeze({
    id: 1, numero: 712, pagoEm: '2026-11-09T03:00:00Z',
    data: '2026-11-01T02:45:09.123Z', finalizadoEm: '2026-11-01T03:15:35.567Z',
    pagamentos: { pix: 10 }, log: [{ status: 'finalizado', data: '2026-11-01T03:15:35.567Z' }],
  });
  assert.deepEqual(alterarDia(pedido, '2026-11-18', agora), {
    data: '2026-11-18T02:45:09.123Z',
    finalizadoEm: '2026-11-18T03:15:35.567Z',
  });
  assert.equal(alterarDia(pedido, '2026-11-01', agora), null);
});

test('mantém hora durante mudança de estação e não cria encerramento em pedido aberto', () => {
  const pedido = { data: '2018-12-01T14:00:10.000Z', finalizadoEm: null };
  assert.deepEqual(alterarDia(pedido, '2026-08-01', agora), { data: '2026-08-01T15:00:10.000Z' });
  assert.throws(() => alterarDia(pedido, '2026-11-29', agora), /futur/);
  assert.throws(() => alterarDia({ data: 'data corrompida' }, '2026-08-01', agora), RangeError);
});

test('exporta a mesma API para scripts no navegador', () => {
  const contexto = vm.createContext({});
  vm.runInContext(fs.readFileSync(path.join(__dirname, '../order-dates.js'), 'utf8'), contexto);
  assert.equal(contexto.DatasPedido.diaBrasil('2026-11-01T02:45:12.300Z'), '2026-10-31');
  assert.equal(contexto.DatasPedido.criarData('2026-11-28', '10:00', agora), '2026-11-28T13:00:00.000Z');
});
