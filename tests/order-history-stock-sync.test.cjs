const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const vm = require('node:vm');
const ComprasDuplicadas = require('../purchase-duplicates.js');
const NumerosHistorico = require('../order-history-numbering.js');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const inicioMerge = html.indexOf('function clonarDadosEstado(');
const fimMerge = html.indexOf('window.notaCompraIgual=', inicioMerge);
const lerEstado = html.slice(html.indexOf('async function lerEstadoComVendas('), html.indexOf('function carregarLojas()'));
const inicioEscritor = html.indexOf('async function subirParaServidor(');
const fimEscritor = html.indexOf('window.__subirSupabase=', inicioEscritor);
const inicioErroBaixa = html.indexOf('function erroBaixaVendaManual(');
const fimErroBaixa = html.indexOf('function planejarBaixaVendaManual(', inicioErroBaixa);
const inicioProjecao = html.indexOf('function projetarVendaManualComBaixa(');
const fimProjecao = html.indexOf('async function gravarVendaManualComBaixa(', inicioProjecao);
assert(inicioMerge >= 0 && fimMerge > inicioMerge && inicioEscritor >= 0 && fimEscritor > inicioEscritor);
assert(inicioErroBaixa >= 0 && fimErroBaixa > inicioErroBaixa && inicioProjecao >= 0 && fimProjecao > inicioProjecao);
const codigo = [
  lerEstado,
  html.slice(inicioMerge, fimMerge),
  html.slice(inicioEscritor, fimEscritor),
  html.slice(inicioErroBaixa, fimErroBaixa),
  html.slice(inicioProjecao, fimProjecao),
].join('\n');

function criarEstado(estoque) {
  function loja(saldo) {
    return {
      produtos: [{ id: 'coca', nome: 'Coca-Cola', estoque: saldo, custo: 4 }],
      pedidos: [], historico: [], despesas: [], ingredientes: [], paes: [], clientes: [],
    };
  }
  return { porLoja: { loja1: loja(estoque), loja2: loja(20) } };
}

function operacao(id) {
  return {
    loja: 'loja1',
    venda: {
      id, status: 'finalizado', data: '2026-11-29T16:00:00.000Z',
      subtotal: 10, taxaEntrega: 0, total: 10, pago: true, pagamento: 'pix',
      itens: [{ produtoId: 'coca', nome: 'Coca-Cola', qtd: 2, preco: 5 }],
      baixaEstoqueVendaManual: [{ colecao: 'produtos', id: 'coca', qtd: 2 }],
    },
  };
}

function criarServidor(base) {
  const servidor = {
    dados: structuredClone(base), versao: 'inicial', gravacoes: [], tentativas: [],
    leituras: 0, perderProximaResposta: false, instante: 1700000000000,
    alterarPorOutroAparelho(alterar) {
      alterar(this.dados);
      this.versao = new Date(this.instante++).toISOString();
    },
  };
  servidor.supa = {
    from(tabela) {
      assert.equal(tabela, 'estado');
      return {
        update(payload) {
          const filtros = {};
          const consulta = {
            eq(campo, valor) { filtros[campo] = valor; return consulta; },
            async select(colunas) {
              assert.equal(colunas, 'id');
              assert.equal(filtros.id, 'atual');
              servidor.tentativas.push(structuredClone(payload.dados));
              if (filtros.atualizado_em !== servidor.versao) return { data: [], error: null };
              servidor.dados = structuredClone(payload.dados);
              servidor.versao = payload.atualizado_em;
              servidor.gravacoes.push(structuredClone(servidor.dados));
              if (servidor.perderProximaResposta) {
                servidor.perderProximaResposta = false;
                return { data: null, error: new Error('Resposta da confirmação perdida') };
              }
              return { data: [{ id: 'atual' }], error: null };
            },
          };
          return consulta;
        },
        select(colunas) {
          assert.equal(colunas, '*');
          const consulta = {
            eq(campo, valor) {
              assert.equal(campo, 'id');
              assert.equal(valor, 'atual');
              return consulta;
            },
            async maybeSingle() {
              servidor.leituras++;
              return {
                data: { id: 'atual', dados: structuredClone(servidor.dados), atualizado_em: servidor.versao },
                error: null,
              };
            },
          };
          return consulta;
        },
      };
    },
  };
  return servidor;
}

function criarAparelho(servidor, base) {
  let dadosLocais = structuredClone(base);
  const contexto = vm.createContext({
    window: { __authPermitido: true, ComprasDuplicadas, NumerosHistorico },
    ComprasDuplicadas, supa: servidor.supa, cacheHistoricoVendas: null,
    estadoBaseSincronizado: structuredClone(base), ultimaAtualizacao: servidor.versao,
    salvandoRemoto: false, salvarPendente: false, promessaSincronizacao: null,
    estadoLocalSujo: false, revisaoLocal: 0, notaCompraEmSincronizacaoId: null,
    atualizacoesProprias: new Set(),
    lojaAtivaId: 'loja1', reservadoProprio: () => 0, reservadoIng: () => 0, reservadoPao: () => 0,
    capturarEstado() { return dadosLocais; },
    aplicarDadosEstadoAtual(dados) { dadosLocais = structuredClone(dados); },
    toast() {}, console: { warn() {} },
    setTimeout(fn, atraso) { if (atraso < 1000) queueMicrotask(fn); return 1; },
    Date: class extends Date { constructor(...args) { super(...(args.length ? args : [servidor.instante++])); } },
  });
  vm.runInContext(codigo, contexto);
  return {
    salvar: operacaoVenda => contexto.subirParaServidor(operacaoVenda),
    alterar: fn => { fn(dadosLocais); contexto.revisaoLocal++; },
    get dados() { return structuredClone(dadosLocais); },
  };
}

test('duas vendas antigas independentes gravam juntas com suas baixas ao reconciliar o saldo', async () => {
  const base = criarEstado(10);
  const servidor = criarServidor(base);
  const a = criarAparelho(servidor, base);
  const b = criarAparelho(servidor, base);
  const vendaA = operacao('venda-a');
  const vendaB = operacao('venda-b');
  const resultados = await Promise.all([a.salvar(vendaA), b.salvar(vendaB)]);

  assert(resultados.every(resultado => resultado.ok), resultados.map(resultado => resultado.error?.message).join(' '));
  assert(servidor.leituras > 2, 'o segundo aparelho relê o saldo após perder a gravação condicional');
  assert.equal(servidor.tentativas.length, 3);
  assert.deepEqual(servidor.gravacoes.map(({ porLoja: { loja1 } }) => [loja1.historico.length, loja1.produtos[0].estoque]), [[1, 8], [2, 6]]);
  assert.deepEqual(servidor.dados.porLoja.loja1.historico.map(venda => venda.id).sort(), ['venda-a', 'venda-b']);
  assert.deepEqual(servidor.dados.porLoja.loja1.historico.map(venda => venda.numeroHistorico).sort(), [1, 2]);
  assert.equal(servidor.dados.porLoja.loja1.contadores.historico, 2);
  assert.deepEqual(servidor.dados.porLoja.loja2, base.porLoja.loja2);
});

test('confirmar de novo depois de perder a resposta preserva uma baixa e a alteração de outro aparelho', async () => {
  const base = criarEstado(10);
  const servidor = criarServidor(base);
  const aparelho = criarAparelho(servidor, base);
  const tentativa = operacao('venda-repetida');
  servidor.perderProximaResposta = true;

  assert.equal((await aparelho.salvar(tentativa)).ok, false);
  assert.deepEqual(aparelho.dados, base, 'uma resposta perdida não deve baixar o estoque local em separado');
  assert.equal(servidor.dados.porLoja.loja1.produtos[0].estoque, 8);
  assert.deepEqual(servidor.dados.porLoja.loja1.historico, [{...tentativa.venda,numeroHistorico:1}]);
  servidor.alterarPorOutroAparelho(dados => {
    dados.porLoja.loja1.clientes.push({ id: 'outro-cliente', nome: 'Outro cliente' });
  });

  assert.equal((await aparelho.salvar(tentativa)).ok, true);
  assert(servidor.leituras > 0);
  const loja = servidor.dados.porLoja.loja1;
  assert.equal(loja.produtos[0].estoque, 8);
  assert.deepEqual(loja.historico, [{...tentativa.venda,numeroHistorico:1}]);
  assert.deepEqual(loja.clientes, [{ id: 'outro-cliente', nome: 'Outro cliente' }]);
  assert.deepEqual(aparelho.dados, servidor.dados);
});

test('identifica a venda já numerada pelo mesmo ID após perder a resposta sem dar baixa', async () => {
  const base=criarEstado(10);
  const servidor=criarServidor(base);
  const aparelho=criarAparelho(servidor,base);
  const {baixaEstoqueVendaManual,...venda}=operacao('venda-sem-baixa').venda;
  aparelho.alterar(dados=>dados.porLoja.loja1.historico.push(venda));
  servidor.perderProximaResposta=true;

  assert.equal((await aparelho.salvar()).ok,false);
  assert.equal(aparelho.dados.porLoja.loja1.historico[0].numeroHistorico,undefined);
  assert.equal((await aparelho.salvar()).ok,true);
  assert.deepEqual(aparelho.dados.porLoja.loja1.historico,[{...venda,numeroHistorico:1}]);
  assert.equal(servidor.dados.porLoja.loja1.produtos[0].estoque,10);
});

test('a primeira edição de data preserva o número já previsto para um pedido legado', async () => {
  const base=criarEstado(10);
  base.porLoja.loja1.historico=[
    {id:'legada-a',numero:5,data:'2026-10-26T23:01:00Z'},
    {id:'legada-b',numero:5,data:'2026-10-26T23:29:00Z'},
  ];
  const servidor=criarServidor(base);
  const aparelho=criarAparelho(servidor,base);
  aparelho.alterar(dados=>{dados.porLoja.loja1.historico[0].data='2026-10-28T23:01:00Z';});

  assert.equal((await aparelho.salvar()).ok,true);
  assert.deepEqual(aparelho.dados.porLoja.loja1.historico.map(v=>[v.numero,v.numeroHistorico]),[[5,1],[5,2]]);
});

test('concorrência sem saldo recusa a segunda venda antiga sem publicar o pedido nem uma baixa parcial', async () => {
  const base = criarEstado(3);
  const servidor = criarServidor(base);
  const a = criarAparelho(servidor, base);
  const b = criarAparelho(servidor, base);
  const resultados = await Promise.all([a.salvar(operacao('venda-a')), b.salvar(operacao('venda-b'))]);

  assert.equal(resultados.filter(resultado => resultado.ok).length, 1);
  assert(servidor.leituras > 2, 'relê o saldo após perder a gravação condicional para o outro aparelho');
  assert.equal(servidor.gravacoes.length, 1);
  assert.equal(servidor.dados.porLoja.loja1.produtos[0].estoque, 1);
  assert.equal(servidor.dados.porLoja.loja1.historico.length, 1);
  assert.equal(resultados.find(resultado => !resultado.ok).error.code, 'VENDA_ANTIGA_ESTOQUE');
});
