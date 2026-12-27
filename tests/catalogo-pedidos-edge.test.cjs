const assert = require('node:assert/strict');
const { test } = require('node:test');

const origem = 'https://reidachapa.github.io';
const tokenAtendente = 'sessao.atendente.assinatura';
const tokenGerente = 'sessao.gerente.assinatura';
const tokenSemMfa = 'sessao.semMfa.assinatura';
const urlPublica = origem + '/rei-da-chapa/cardapio/';
const id = '0c41134f-ae65-4dba-8274-b0917dd1c089';
const revisao = '50bb1bd9-2541-401a-8364-12306768afe2';
const estado = { atendimento: { estado: 'aberto' }, revisao, versao: '2026-12-03T01:00:00Z', dados: { porLoja: { l1: {
  produtos: [{ id: 'suco', nome: 'Suco', preco: 7.5, estoque: 3, categoria: 'Suco', custo: 4, margem: 30 }],
  clientes: [{ nome: 'Interno' }],
} } } };

async function cenario(rede, extras = {}) {
  const { criarManipulador } = await import('../supabase/functions/rei-catalogo-pedidos/index.ts');
  const chamadas = [];
  const tratar = criarManipulador({
    url: 'https://app.example', servico: 'simulado', publica: 'publica', urlPublica,
    origens: [], permitirLocal: false, ...extras,
    rede: async (url, config) => {
      if (url === 'https://app.example/rest/v1/rpc/rei_pdv_sessao') {
        assert.equal(config.headers.apikey, 'publica');
        const token = config.headers.Authorization;
        if (token === `Bearer ${tokenSemMfa}`) return Response.json({ perfil: 'gerente', verificado: false });
        if (token === `Bearer ${tokenGerente}`) return Response.json({ perfil: 'gerente', verificado: true });
        if (token === `Bearer ${tokenAtendente}`) return Response.json({ perfil: 'atendente', verificado: true });
        return Response.json({}, { status: 401 });
      }
      assert.equal(url, 'https://app.example/rest/v1/rpc/rei_catalogo_fila');
      assert.equal(config.headers.apikey, 'simulado');
      const { p_acao, p_dados } = JSON.parse(config.body);
      chamadas.push(p_acao);
      return Response.json(await rede(p_acao, p_dados));
    },
  });
  const chamar = (action, dados = {}, auth = '', origin = origem) => tratar(new Request('https://app.example', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth, Origin: origin },
    body: JSON.stringify({ action, ...dados }),
  }));
  return { chamar, chamadas };
}

test('cardápio público entrega nome e preço de venda com campos de vitrine enumerados', async () => {
  const { chamar, chamadas } = await cenario(acao => acao === 'snapshot' ? estado : null);
  const resposta = await chamar('catalog');
  assert.equal(resposta.status, 200);
  assert.equal(resposta.headers.get('access-control-allow-origin'), origem);
  assert.deepEqual(await resposta.json(), { atendimento: { estado: 'aberto' }, loja: 'Rei da Chapa', whatsapp: '5537991958777', produtos: [
    { id: 'suco', nome: 'Suco', categoria: 'Suco', descricao: '', preco: 750, quantidadeDisponivel: 3, adicionais: [] },
  ] });
  assert.deepEqual(chamadas, ['snapshot']);
});

test('Cloudflare serve o cardápio público e o PDV informa seu endereço', async () => {
  const url = 'https://conveniencia-rei-da-chapa.pages.dev/';
  const cloudflare = new URL(url).origin;
  const { chamar } = await cenario(acao => acao === 'snapshot' ? estado : { ativo: false }, { urlPublica: undefined });
  const publico = await chamar('catalog', {}, '', cloudflare);
  assert.equal(publico.status, 200);
  assert.equal(publico.headers.get('access-control-allow-origin'), cloudflare);
  assert.equal((await chamar('settings', {}, '', cloudflare)).status, 401);
  const ajustes = await chamar('settings', {}, `Bearer ${tokenGerente}`);
  assert.deepEqual(await ajustes.json(), { ativo: false, url });
});

test('a fila exige sessão da loja com segundo fator e origem permitida', async () => {
  const { chamar, chamadas } = await cenario(() => []);
  assert.equal((await chamar('list')).status, 401);
  assert.equal((await chamar('list', {}, 'Bearer 234')).status, 401);
  assert.equal((await chamar('list', {}, `Bearer ${tokenSemMfa}`)).status, 401);
  assert.equal((await chamar('list', {}, `Bearer ${tokenAtendente}`, 'https://example.org')).status, 403);
  assert.deepEqual(chamadas, []);
  assert.deepEqual(await (await chamar('list', {}, `Bearer ${tokenAtendente}`)).json(), { pedidos: [] });
  assert.deepEqual(chamadas, ['list']);
});

test('configuração exige sessão de gerente com segundo fator e URL autorizada antes de abrir', async () => {
  const { chamar, chamadas } = await cenario((acao, dados) => ({ ativo: acao === 'setActive' && dados.ativo }));
  for (const auth of ['', `Bearer ${tokenSemMfa}`]) {
    assert.equal((await chamar('settings', {}, auth)).status, 401);
    assert.equal((await chamar('setActive', { ativo: true }, auth)).status, 401);
  }
  assert.equal((await chamar('settings', {}, `Bearer ${tokenAtendente}`)).status, 403);
  assert.deepEqual(chamadas, []);
  const gerente = `Bearer ${tokenGerente}`;
  assert.deepEqual(await (await chamar('settings', {}, gerente)).json(), { ativo: false, url: urlPublica });
  assert.equal((await chamar('setActive', { ativo: 'true' }, gerente)).status, 400);
  assert.deepEqual(await (await chamar('setActive', { ativo: true }, gerente)).json(), { ativo: true, url: urlPublica });
  assert.deepEqual(chamadas, ['settings', 'setActive']);

  for (const url of ['', 'https://outro.example/cardapio/', 'http://reidachapa.github.io/cardapio/']) {
    const { chamar: semLink, chamadas: chamadasSemLink } = await cenario(() => ({ ativo: false }), { urlPublica: url });
    assert.deepEqual(await (await semLink('settings', {}, gerente)).json(), { ativo: false, url: null });
    const resposta = await semLink('setActive', { ativo: true }, gerente);
    assert.equal(resposta.status, 409);
    assert.equal((await resposta.json()).code, 'LINK_NAO_CONFIGURADO');
    assert.deepEqual(chamadasSemLink, ['settings']);
  }
});

test('somente gerente com segundo fator pode ler ou salvar a seleção', async () => {
  const { chamar, chamadas } = await cenario((acao, dados) => {
    if (acao === 'setSelection') {
      assert.deepEqual(dados, { ids: ['suco'], revisao });
      return { ids: dados.ids, revisao };
    }
    assert.equal(acao, 'gestaoSnapshot');
    return { ids: ['suco', 'interno'], revisao, produtos: [
      { id: 'suco', nome: 'Suco', categoria: 'Suco', quantidadeDisponivel: 62, custo: 300 },
      { id: 'interno', nome: 'Máquina', categoria: 'Patrimônio' },
    ] };
  });
  assert.equal((await chamar('selection', {}, `Bearer ${tokenAtendente}`)).status, 403);
  assert.equal((await chamar('setSelection', { ids: ['suco'], revisao }, `Bearer ${tokenSemMfa}`)).status, 401);
  const resposta = await chamar('setSelection', { ids: ['suco'], revisao }, `Bearer ${tokenGerente}`);
  assert.deepEqual(await resposta.json(), { ids: ['suco'], revisao, produtos: [{ id: 'suco', nome: 'Suco', categoria: 'Suco', quantidadeDisponivel: 62 }] });
  assert.deepEqual(chamadas, ['setSelection', 'gestaoSnapshot']);
});

test('criação grava o preço do servidor e o mesmo envio recupera o comprovante', async () => {
  let recebido;
  const { chamar, chamadas } = await cenario((acao, dados) => {
    if (acao === 'snapshot') return estado;
    if (acao === 'replay') return recebido ?? null;
    assert.equal(acao, 'create');
    assert.equal(dados.versao, estado.versao);
    assert.equal(dados.revisao, revisao);
    assert.match(dados.assinatura, /^[0-9a-f]{64}$/);
    assert.match(dados.fonte, /^[0-9a-f]{64}$/);
    recebido = { id: dados.id, referencia: 'CAT01', itens: dados.itens, total: dados.total };
    return recebido;
  });
  const envio = { requestId: id, itens: [{ produtoId: 'suco', quantidade: 2, adicionais: [] }] };
  const conflito = await chamar('create', { ...envio, totalEsperado: 1400 });
  assert.equal(conflito.status, 409);
  assert.equal((await conflito.json()).code, 'CATALOGO_ALTERADO');
  const primeira = await chamar('create', { ...envio, totalEsperado: 1500 });
  assert.equal(primeira.status, 200);
  assert.equal(recebido.itens[0].preco, 750);
  assert.deepEqual(await primeira.json(), { pedido: recebido });
  assert.deepEqual(await (await chamar('create', { ...envio, totalEsperado: 1500 })).json(), { pedido: recebido });
  assert.deepEqual(chamadas, ['replay', 'snapshot', 'replay', 'snapshot', 'create', 'replay']);
});

test('seleção apresenta produtos comuns inclusive em categorias legadas e exclui restritos', async () => {
  const produtos = [
    { id: 'lata', nome: '473ml Antarctica', categoria: 'Produtos', quantidadeDisponivel: 12 },
    { id: 'fera', nome: '+ Fera 100gr', categoria: 'Batata / Pipoca / Salgadinho', quantidadeDisponivel: 3 },
    { id: 'box', nome: 'Box', categoria: 'Produtos' },
    { id: 'tabaco', nome: 'Cigarro', categoria: 'Cigarro Isqueiro' },
    { id: 'frasco', nome: 'Embalagem de gelo', categoria: 'Gelo' },
  ];
  const { chamar } = await cenario(() => ({ produtos, revisao, ids: [] }));
  const resposta = await chamar('selection', {}, 'Bearer ' + tokenGerente);
  assert.deepEqual(await resposta.json(), { produtos: produtos.slice(0, 3), revisao, ids: [] });
});

test('produtos de venda, utilidades neutras e itens restritos na escolha e na vitrine', async () => {
  const lista = [
    ['Biscoito recheado','Biscoito/Salgadinho'], ['Salgadinho milho','Novidades'],
    ['Rexona aerosol','Farmácia/Higiene Pessoal'], ['Embalagem avulsa','Embalagem'],
    ['Isqueiro comum','Tabacaria'], ['Fósforo','Tabacaria'], ['Sabonete','Produtos'],
    ['Copo descartável 200ml','Embalagem'], ['Orloff 500ml','Produtos'],
    ['Isqueiro Marlboro','Tabacaria'], ['Seda','Produtos'], ['Vape','Bebida'], ['Cigarro','Produtos'],
    ['Dipirona','Farmácia/Higiene Pessoal'], ['Isqueiro de maçarico','Tabacaria'],
    ['Embalagem uso interno','Embalagem'], ['Gelo','Insumos'], ['Seda de enrolar','Mercearia'],
    ['Isqueiro Camel','Utilidades'], ['Rexona','Tabacaria'], ['Medicamento','Farmácia'], ['Neosaldina','Farmácia / Higiene Pessoal'],
  ].map(([nome,categoria],i)=>({nome,categoria,id:'p'+i,preco:3,estoque:5,quantidadeDisponivel:5}));
  lista[4].descricao='Publicidade de tabaco';
  const { chamar } = await cenario(acao => acao==='gestaoSnapshot'
    ? {produtos:lista,ids:[],revisao}
    : {...estado,dados:{porLoja:{l1:{produtos:lista}}}});
  for (const acao of ['selection','catalog']) {
    const {produtos} = await (await chamar(acao,{},'Bearer '+tokenGerente)).json();
    assert.deepEqual(produtos.map(p=>p.id).sort(), lista.slice(0,9).map(p=>p.id));
    assert.ok(!JSON.stringify(produtos).includes('Publicidade'));
    assert.equal(produtos.find(p=>p.id==='p4').categoria,acao==='catalog'?'Utilidades':'Tabacaria');
  }
});

test('seleção salva persiste no zero e na reposição com reserva, sem incluir vizinho',async()=>{
  const produtos=['a','b'].map(id=>({id,nome:'Biscoito '+id,categoria:'Biscoito/Salgadinho',preco:4,estoque:10}));
  let ids=[];
  const {chamar}=await cenario((acao,dados)=>{
    if(acao==='setSelection'){ids=dados.ids; return {ids,revisao};}
    if(acao==='gestaoSnapshot')return {ids,revisao,produtos:produtos.map(p=>({...p,quantidadeDisponivel:p.estoque}))};
    assert.equal(acao,'snapshot');
    // Contrato SQL: somente IDs selecionados e saldo líquido de reservas.
    return {...estado,dados:{porLoja:{l1:{produtos:produtos.filter(p=>ids.includes(p.id))}}}};
  });
  const gerente='Bearer '+tokenGerente;
  const salvar=await chamar('setSelection',{ids:['a'],revisao},gerente);
  assert.deepEqual((await salvar.json()).ids,['a']);
  for (const saldo of [10,0,15,15-4]){
    produtos[0].estoque=saldo;
    const painel=await (await chamar('selection',{},gerente)).json();
    assert.deepEqual(painel.ids,['a']);
    assert.equal(painel.produtos[0].quantidadeDisponivel,saldo);
    const publico=await (await chamar('catalog')).json();
    assert.deepEqual(publico.produtos.map(p=>[p.id,p.quantidadeDisponivel]),saldo?[['a',saldo]]:[]);
  }
});
