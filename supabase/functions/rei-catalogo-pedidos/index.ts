import { contatoCheckout, localRetirada } from './checkout.ts';
import { incluirCombos, validarOferta, Falha, MAXIMO_TOTAL_CENTAVOS, cotar, lerCatalogo, lerItens, objeto, secaoPublica, uuid } from './catalogo.ts';
import type { Registro } from './catalogo.ts';

const ORIGEM_PDV = 'https://reidachapa.github.io';
const ORIGEM_CATALOGO = 'https://conveniencia-rei-da-chapa.pages.dev';
const LINK_CATALOGO = `${ORIGEM_CATALOGO}/`;
const WHATSAPP = '5537991958777';
const FORMATO_JWT = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;
const LIMITE_CORPO = 16_384;
const codificador = new TextEncoder();

type Config = {
  url: string;
  servico: string;
  publica: string;
  urlPublica?: string;
  origens: string[];
  permitirLocal: boolean;
  rede?: typeof fetch;
};

function hexadecimal(bytes: ArrayBuffer): string {
  return Array.from(new Uint8Array(bytes), valor => valor.toString(16).padStart(2, '0')).join('');
}

async function hash(texto: string): Promise<string> {
  return hexadecimal(await crypto.subtle.digest('SHA-256', codificador.encode(texto)));
}

async function lerCorpo(requisicao: Request): Promise<Registro> {
  if (!requisicao.headers.get('content-type')?.toLowerCase().startsWith('application/json') || !requisicao.body) {
    throw new Falha('Envie os dados em JSON.', 400, 'REQUISICAO_INVALIDA');
  }
  const leitor = requisicao.body.getReader();
  const decodificador = new TextDecoder();
  let tamanho = 0;
  let texto = '';
  try {
    for (;;) {
      const trecho = await leitor.read();
      if (trecho.done) break;
      tamanho += trecho.value.byteLength;
      if (tamanho > LIMITE_CORPO) {
        await leitor.cancel();
        throw new Falha('O pedido ultrapassou o tamanho permitido.', 413, 'REQUISICAO_GRANDE');
      }
      texto += decodificador.decode(trecho.value, { stream: true });
    }
    texto += decodificador.decode();
    try {
      return objeto(JSON.parse(texto));
    } catch {
      throw new Falha('Dados do pedido inválidos.', 400, 'REQUISICAO_INVALIDA');
    }
  } finally {
    leitor.releaseLock();
  }
}

export function criarManipulador(config: Config) {
  const rede = config.rede ?? fetch;
  const origemFotos = new URL(config.url).origin;
  const origens = new Set([ORIGEM_PDV, ORIGEM_CATALOGO, ...config.origens]);
  const permiteOrigemLocal = (origem: string) =>
    config.permitirLocal && /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d{1,5})?$/.test(origem);
  const aceitaOrigem = (origem: string) => origens.has(origem) || permiteOrigemLocal(origem);

  function validarUrlPublica(valor: string): string | null {
    try {
      const url = new URL(valor.trim());
      if ((url.protocol === 'https:' || permiteOrigemLocal(url.origin)) && aceitaOrigem(url.origin) &&
        !url.username && !url.password && !url.search && !url.hash) return url.href;
    } catch {
      // O cardápio permanece fechado até que uma URL válida seja configurada.
    }
    return null;
  }
  const urlPublica = validarUrlPublica(config.urlPublica ?? LINK_CATALOGO);

  async function exigirSessao(requisicao: Request, gerente: boolean) {
    const token = requisicao.headers.get('authorization')?.match(/^Bearer (\S+)$/i)?.[1] || '';
    const negado = () => new Falha('Entre no PDV para continuar.', 401, 'ACESSO_NEGADO');
    if (token.length > 8192 || !FORMATO_JWT.test(token)) throw negado();
    const resposta = await rede(`${origemFotos}/rest/v1/rpc/rei_pdv_sessao`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', apikey: config.publica, Authorization: `Bearer ${token}` },
      body: '{}',
      signal: AbortSignal.timeout(6500),
    });
    if (resposta.status === 401 || resposta.status === 403) throw negado();
    if (!resposta.ok) throw new Error('Falha ao verificar a sessão.');
    const sessao = objeto(await resposta.json());
    if (sessao.verificado !== true || (sessao.perfil !== 'gerente' && sessao.perfil !== 'atendente')) throw negado();
    if (gerente && sessao.perfil !== 'gerente') {
      throw new Falha('Apenas o gerente pode configurar o cardápio.', 403, 'ACESSO_NEGADO');
    }
    return sessao.perfil;
  }

  async function banco(acao: string, dados: Registro) {
    const resposta = await rede(`${origemFotos}/rest/v1/rpc/rei_catalogo_fila`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: config.servico,
        Authorization: `Bearer ${config.servico}`,
      },
      body: JSON.stringify({ p_acao: acao, p_dados: dados }),
      signal: AbortSignal.timeout(6500),
    });
    if (!resposta.ok) {
      const erro = objeto(await resposta.json().catch(() => null));
      if (erro.code === '23514' && erro.message === 'PDV_ACESSO_ABERTO') {
        throw new Falha('Ative a proteção do PDV antes de liberar o cardápio.', 409, 'PDV_ACESSO_ABERTO');
      }
      throw new Error(`Falha no banco (${resposta.status})`);
    }
    const valor: unknown = await resposta.json();
    const erro = objeto(valor);
    if (typeof erro.status === 'number' && typeof erro.message === 'string' && typeof erro.code === 'string') {
      throw new Falha(erro.message, erro.status, erro.code);
    }
    return valor;
  }

  async function snapshot() {
    const estado = objeto(await banco('snapshot', {}));
    const atendimento = objeto(estado.atendimento);
    if (typeof estado.versao !== 'string' || typeof estado.revisao !== 'string' ||
        !['aberto', 'fechado', 'pausado'].includes(String(atendimento.estado))) {
      throw new Falha('Cardápio indisponível agora.', 503, 'CATALOGO_INDISPONIVEL');
    }
    return { atendimento, catalogo: incluirCombos(lerCatalogo(estado.dados, origemFotos), estado.combos), versao: estado.versao, revisao: estado.revisao };
  }

  async function selecaoDoGerente() {
    const tela = objeto(await banco('gestaoSnapshot', {}));
    if (typeof tela.revisao !== 'string' || !Array.isArray(tela.ids) || !Array.isArray(tela.produtos)) {
      throw new Error('Seleção do cardápio indisponível.');
    }
    const produtos = tela.produtos.map(objeto).filter(item => typeof item.id === 'string' &&
      typeof item.nome === 'string' && typeof item.categoria === 'string' && secaoPublica(item.categoria, item.nome))
      .map(({ id, nome, categoria, quantidadeDisponivel }) => ({ id, nome, categoria, quantidadeDisponivel }));
    const elegiveis = new Set(produtos.map(produto => produto.id));
    return { produtos, revisao: tela.revisao, ids: tela.ids.filter(id => elegiveis.has(id)) };
  }

  async function receberPedido(entrada: Registro, requisicao: Request) {
    const id = uuid(entrada.requestId);
    const itens = lerItens(entrada.itens);
    const total = entrada.totalEsperado;
    if (typeof total !== 'number' || !Number.isSafeInteger(total) || total <= 0 || total > MAXIMO_TOTAL_CENTAVOS) {
      throw new Falha('Confira o total do pedido.', 400, 'TOTAL_INVALIDO');
    }
    const entrega = entrada.modalidade === undefined ? {} : {
      modalidade: entrada.modalidade, taxaEntregaEsperada: entrada.taxaEntregaEsperada
    };
    if (entrada.modalidade !== undefined && !['retirada','entrega'].includes(String(entrada.modalidade))) {
      throw new Falha('Escolha entrega ou retirada.', 400, 'MODALIDADE_INVALIDA');
    }
    const checkout=entrada.action==='checkout' ? {contato:contatoCheckout(entrada.contato,entrada.modalidade)} : {};
    const recuperacao = entrada.action==='checkout' && entrada.chaveRetomada !== undefined
      ? {retomada:await hash(uuid(entrada.chaveRetomada))} : {};
    const assinatura = await hash(JSON.stringify({ itens, total, ...entrega, ...checkout, ...recuperacao }));
    const existente = await banco('replay', { id, assinatura });
    if (existente) return existente;

    const ip = requisicao.headers.get('cf-connecting-ip') || requisicao.headers.get('x-real-ip') || '';
    const endereco = /^[a-f\d:.]{3,45}$/i.test(ip) ? ip : 'indefinido';
    const chave = await crypto.subtle.importKey('raw', codificador.encode(config.servico),
      { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const fonte = hexadecimal(await crypto.subtle.sign('HMAC', chave, codificador.encode('rei-catalogo:' + endereco)));
    for (let tentativa = 0; tentativa < 2; tentativa++) {
      const { catalogo, versao, revisao } = await snapshot();
      try {
        const cotado = cotar(catalogo, itens, total);
        return await banco(entrada.action === 'checkout' ? 'createCheckout' : 'create', { id, assinatura, fonte, versao, revisao, ...cotado, ...entrega, ...checkout, ...recuperacao });
      } catch (erro) {
        if (erro instanceof Falha && erro.code === 'ESTOQUE_ALTERADO') {
          const repetido = await banco('replay', { id, assinatura });
          if (repetido) return repetido;
        }
        if (!(erro instanceof Falha) || erro.code !== 'CATALOGO_DESATUALIZADO' || tentativa === 1) throw erro;
      }
    }
  }

  return async function responder(requisicao: Request): Promise<Response> {
    const origem = requisicao.headers.get('origin');
    const headers = new Headers({
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      Vary: 'Origin',
    });
    if (origem && !aceitaOrigem(origem)) return new Response(null, { status: 403, headers });
    if (origem) headers.set('Access-Control-Allow-Origin', origem);
    const json = (valor: unknown, status = 200) => Response.json(valor, { status, headers });
    if (requisicao.method === 'OPTIONS') {
      headers.set('Access-Control-Allow-Methods', 'POST, OPTIONS');
      headers.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
      return new Response(null, { status: 204, headers });
    }
    if (requisicao.method !== 'POST') return json({ code: 'METODO_INVALIDO', message: 'Use POST.' }, 405);

    try {
      const entrada = await lerCorpo(requisicao);
      const acao = entrada.action;
      if (acao === 'recoverCheckout') {
        return json(await banco(acao,{id:uuid(entrada.requestId),retomada:await hash(uuid(entrada.chaveRetomada))}));
      }
      if (acao === 'deliveryQuote') return json(await banco(acao, {}));
      if (acao === 'deliverySettings' || acao === 'setDeliverySettings') {
        await exigirSessao(requisicao, true);
        return json(await banco(acao, acao === 'deliverySettings' ? {} : { faixas: entrada.faixas, revisao: entrada.revisao }));
      }
      if (acao === 'catalog') {
        const { catalogo, atendimento } = await snapshot();
        const produtos = catalogo.produtos.map(produto => produto.publico);
        produtos.sort((a, b) => a.categoria.localeCompare(b.categoria, 'pt-BR') || a.nome.localeCompare(b.nome, 'pt-BR'));
        return json({ loja: 'Rei da Chapa', whatsapp: WHATSAPP, produtos, atendimento });
      }
      if (acao === 'setPickup') {
        await exigirSessao(requisicao,true);
        return json(await banco(acao,localRetirada(entrada.local)));
      }
      if (acao === 'create' || acao === 'checkout') {
        return json({ pedido: await receberPedido(entrada, requisicao) });
      }
      if (acao === 'combos' || acao === 'saveCombo') {
        await exigirSessao(requisicao,true);
        const selecao=await selecaoDoGerente();
        if (acao==='combos') {
          const ofertas=objeto(await banco('combos',{}));
          const livres=new Map(selecao.produtos.map(p=>[p.id,Number(p.quantidadeDisponivel)]));
          const disponiveis=(Array.isArray(ofertas.combos)?ofertas.combos:[]).map(objeto)
            .filter(c=>c.ativo && typeof c.nome==='string' && secaoPublica('Combo',c.nome) &&
              Array.isArray(c.partes) && c.partes.every(({id,q})=>selecao.ids.includes(id) && (livres.get(id)??0)>=q))
            .map(c=>c.id);
          return json({...ofertas,ids:selecao.ids,disponiveis});
        }
        const dados=objeto(entrada.combo);
        const oferta=validarOferta(dados);
        if (oferta.ativo && oferta.partes.some(p=>!selecao.ids.includes(p.id))) {
          throw new Falha('Marque os componentes elegíveis em Produtos.',409,'COMPONENTE_INVALIDO');
        }
        const identidade=dados.id?{id:uuid(dados.id),versao:uuid(dados.versao)}:{};
        return json(await banco('saveCombo',{...identidade,oferta}));
      }
      if (acao === 'selection' || acao === 'setSelection') {
        await exigirSessao(requisicao, true);
        if (acao === 'setSelection') await banco('setSelection', { ids: entrada.ids, revisao: entrada.revisao });
        return json(await selecaoDoGerente());
      }
      if (acao === 'settings' || acao === 'setActive') {
        await exigirSessao(requisicao, true);
        if (acao === 'setActive') {
          if (typeof entrada.ativo !== 'boolean') {
            return json({ code: 'CONFIGURACAO_INVALIDA', message: 'Informe se o cardápio deve ficar ativo.' }, 400);
          }
          if (entrada.ativo && !urlPublica) {
            return json({ code: 'LINK_NAO_CONFIGURADO', message: 'Configure o link público antes de ativar o cardápio.' }, 409);
          }
        }
        const configuracao = objeto(await banco(acao, acao === 'settings' ? {} : { ativo: entrada.ativo }));
        if (typeof configuracao.ativo !== 'boolean') throw new Error('Configuração do cardápio indisponível.');
        return json({ ativo: configuracao.ativo, url: urlPublica });
      }
      if (acao === 'liberarAtendimento') {
        await exigirSessao(requisicao, true);
        if (typeof entrada.claimExpiraEm !== 'string' || !Number.isFinite(Date.parse(entrada.claimExpiraEm))) {
          throw new Falha('Atualize a fila antes de liberar o atendimento.', 400, 'ATENDIMENTO_INVALIDO');
        }
        return json(await banco(acao, { id: uuid(entrada.id), claimExpiraEm: entrada.claimExpiraEm }));
      }
      if (acao === 'history') {
        await exigirSessao(requisicao,true);
        const antes=entrada.antes;
        if (antes !== undefined && (typeof antes !== 'string' || !/^[A-F0-9]{12}$/.test(antes)))
          throw new Falha('Referência inválida.',400,'REFERENCIA_INVALIDA');
        return json(await banco('history',{gerenteCheckout:true,antes}));
      }
      if (acao !== 'discard' && acao !== 'list' && acao !== 'claim' && acao !== 'renew' && acao !== 'release' && acao !== 'complete') {
        return json({ code: 'OPERACAO_INVALIDA', message: 'Operação desconhecida.' }, 400);
      }
      const perfil = await exigirSessao(requisicao, false);
      if (acao === 'discard') {
        // O PostgREST já validou este mesmo Bearer em exigirSessao.
        const parte=requisicao.headers.get('Authorization')!.split('.')[1].replace(/-/g,'+').replace(/_/g,'/');
        let autor;
        try { autor=uuid(JSON.parse(atob(parte)).sub); }
        catch { throw new Falha('Sessão inválida.',401,'ACESSO_NEGADO'); }
        return json(await banco(acao,{id:uuid(entrada.id),autor,gerenteCheckout:perfil==='gerente' && entrada.versaoCheckout===1}));
      }
      if (acao === 'list') return json({ pedidos: await banco(acao, {}) });
      const resultado = await banco(acao, { id: uuid(entrada.id), claimToken: uuid(entrada.claimToken),
        ...(perfil === 'gerente' && entrada.versaoCheckout === 1 ? {gerenteCheckout:true} : {}),
        ...(entrada.versaoMontagem === 1 ? { versaoMontagem: 1 } : {}),
        ...(entrada.versaoCombo === 1 ? { versaoCombo: 1 } : {}),
        ...(entrada.versaoFardo === 1 ? { versaoFardo: 1 } : {}) });
      return json((acao === 'claim' || acao === 'renew') ? { pedido: resultado } : resultado);
    } catch (erro) {
      if (erro instanceof Falha) return json({ code: erro.code, message: erro.message }, erro.status);
      return json({ code: 'SERVICO_INDISPONIVEL', message: 'O serviço do cardápio está indisponível agora.' }, 503);
    }
  };
}

if (typeof Deno !== 'undefined') {
  Deno.serve(criarManipulador({
    url: Deno.env.get('SUPABASE_URL')!,
    servico: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    publica: Deno.env.get('SUPABASE_ANON_KEY') ?? '',
    urlPublica: Deno.env.get('REI_CATALOGO_PUBLIC_URL')?.trim() || LINK_CATALOGO,
    origens: (Deno.env.get('REI_CATALOGO_ORIGINS') ?? '').split(',').map(origem => origem.trim()).filter(Boolean),
    permitirLocal: Deno.env.get('REI_CATALOGO_PERMITIR_LOCAL') === 'true',
  }));
}
