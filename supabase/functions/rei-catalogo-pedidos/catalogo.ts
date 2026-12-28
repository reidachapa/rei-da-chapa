export type Registro = Record<string, unknown>;
type Adicional = { id: string; nome: string; preco: number };
type AdicionalPublico = Adicional & { quantidadeDisponivel: number | null };
type ProdutoPublico = {
  partes?: Parte[]; fotos?: string[];
  id: string;
  nome: string;
  categoria: string;
  descricao: string;
  preco: number;
  quantidadeDisponivel: number | null;
  imagem?: string;
  adicionais: AdicionalPublico[];
  vendaDireta?: true;
  unidadesPorFardo?: number;
  vegetariano?: true;
  receita?: { id: string; nome: string; quantidade: number }[];
};
type Produto = { combo?:Combo; publico: ProdutoPublico; insumos: Map<string, number> };
type Catalogo = { produtos: Produto[]; estoque: Map<string, number> };
export type ItemSolicitado = { produtoId: string; quantidade: number; adicionais: string[]; reducoes?: Record<string, number>; fardo?: number };
export type ItemCotado = { produtoId: string; nome: string; quantidade: number; preco: number; adicionais: Adicional[]; fardo?: number; montagem?: { reducoes: { id: string; nome: string; quantidade: number }[]; receita: Record<string, number>; pao: string } };

export const MAXIMO_TOTAL_CENTAVOS = 2_000_000;
const MAXIMO_PRECO_CENTAVOS = 500_000;
const CATEGORIAS_ADICIONAIS = new Set(['carne', 'queijo', 'salada', 'molho']);
const NOME_ADICIONAL = /^(bacon|cheddar|mussarela|mucarela|ovo|ovos|queijo|requeijao)(?: |$)/;
const MEDIDA_FISICA = /^(g|gr|grama|gramas|kg|kilo|kilos|quilo|quilos|quilograma|quilogramas|mg|ml|l|litro|litros)$/;
const FORMATO_ID = /^[a-zA-Z0-9_-]{1,100}$/;
const FORMATO_UUID = /^[a-f\d]{8}-[a-f\d]{4}-[1-8][a-f\d]{3}-[89ab][a-f\d]{3}-[a-f\d]{12}$/i;

export class Falha extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function objeto(valor: unknown): Registro {
  return valor && typeof valor === 'object' && !Array.isArray(valor) ? valor as Registro : {};
}

function registros(valor: unknown): Registro[] {
  return Array.isArray(valor) ? valor.map(objeto) : [];
}

function texto(valor: unknown, limite: number): string {
  return typeof valor === 'string' ? valor.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, limite) : '';
}

function normalizar(valor: unknown): string {
  return texto(valor, 200).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ').trim();
}

// O gerente escolhe os produtos de venda; itens internos e restritos continuam excluídos.
const BLOQUEADO = /\b(tabacos?|tobacco|marlboro|camel|nicotine|fumos?|cigarros?|cigarrilhas?|charutos?|nicotina|narguile|vapes?|pods?|essencias?|sedas?|piteiras?|bongs?|isqueiro macarico|patrimonios?|intern[oa]s?|insumos?|ingredientes?|adicionais|adicional|sem venda|nao vender|nao vendavel|uso da empresa|uso proprio|consumo proprio|medicamentos?|remedios?|comprimidos?|capsulas?|antibioticos?|analgesicos?|neosaldina|dipirona|ibuprofeno|paracetamol|aspirina|mg|restrit[oa]s?)\b/;
const UTILIDADE = /^(?:isqueiros?|fosforos?|caixa de fosforos?)(?: (?:comum|comuns|simples|descartavel|pequeno|grande|mini|[0-9]+|un|unidades?|palitos?))*$/;
const HIGIENE = /\b(rexona|desodorantes?|sabonetes?|shampoos?|condicionador|creme dental|pasta de dente|escova de dentes?|papel higienico|absorventes?|fraldas?|fio dental)\b/;

export function secaoPublica(categoria: string, nome: string): boolean {
  const secao = normalizar(categoria);
  const produto = normalizar(nome);
  if (!produto || BLOQUEADO.test(produto) || /\btabacaria\b/.test(produto)) return false;
  if (secao === 'tabacaria') return UTILIDADE.test(produto);
  if (BLOQUEADO.test(secao) || /\btabacaria\b/.test(secao)) return false;
  if (/\b(isqueiros?|fosforos?)\b/.test(produto)) return UTILIDADE.test(produto);
  if (/\bfarmacia\b/.test(secao)) return HIGIENE.test(produto);
  if (/^embalage(?:m|ns)$/.test(secao)) {
    return /\b(copos? (?:descartaveis|descartavel|drinks?)|avuls[oa]s?|venda|unitari[oa]s?|unidade|vendavel)\b/.test(produto);
  }
  if (/\bembalage(?:m|ns)\b/.test(produto)) return false;
  // Categorias criadas ou renomeadas no PDV não bloqueiam produtos de venda.
  // O snapshot do catálogo já limita aos IDs explicitamente escolhidos pelo gerente.
  return true;
}

function numero(valor: unknown): number {
  const n = typeof valor === 'number' || typeof valor === 'string' ? Number(valor) : 0;
  return Number.isFinite(n) ? n : 0;
}

function centavos(valor: unknown): number {
  const n = Math.round((numero(valor) + Number.EPSILON) * 100);
  return n > 0 && n <= MAXIMO_PRECO_CENTAVOS ? n : 0;
}

function idValido(valor: unknown): valor is string {
  return typeof valor === 'string' && FORMATO_ID.test(valor);
}

export function uuid(valor: unknown): string {
  if (typeof valor !== 'string' || !FORMATO_UUID.test(valor)) {
    throw new Falha('Identificador de pedido inválido.', 400, 'IDENTIFICADOR_INVALIDO');
  }
  return valor.toLowerCase();
}

function fotoPublica(valor: unknown, origem: string): string | undefined {
  if (typeof valor !== 'string' || valor.length > 500) return;
  try {
    const url = new URL(valor);
    if (url.origin === origem && !url.username && !url.password && !url.search && !url.hash &&
      /^\/storage\/v1\/object\/public\/rei-catalogo-fotos\/[a-f\d]{64}\.(?:jpe?g|png|webp)$/.test(url.pathname)) {
      return url.href;
    }
  } catch {
    // Fotos antigas embutidas ou hospedadas em outros domínios ficam fora da vitrine.
  }
}

function unidadeDeAdicional(ing: Registro): boolean {
  if (ing.consumoMedia === true) return true;
  if (MEDIDA_FISICA.test(normalizar(ing.unidadeEstoque))) return false;
  return ing.modoCompra !== 'flexivel' || !MEDIDA_FISICA.test(normalizar(ing.unidade));
}

function saldoDisponivel(estoque: Map<string, number>, chave: string): number {
  return (estoque.get(chave) ?? 0) + 1e-8;
}

function disponivel(estoque: Map<string, number>, chave: string, quantidade: number): boolean {
  return saldoDisponivel(estoque, chave) >= quantidade;
}

function quantidadePublica(limite: number): number | null {
  if (limite < 1) return 0;
  const unidades = Math.floor(limite);
  return Number.isSafeInteger(unidades) ? unidades : null;
}

function quantidadeDisponivelBase(estoque: Map<string, number>, insumos: Map<string, number>): number | null {
  let limite = Infinity;
  for (const [chave, consumo] of insumos) {
    limite = Math.min(limite, saldoDisponivel(estoque, chave) / consumo);
  }
  return quantidadePublica(limite);
}

export function lerCatalogo(dados: unknown, origemFotos: string): Catalogo {
  const raiz = objeto(dados);
  const loja = objeto(objeto(raiz.porLoja).l1);
  const estoque = new Map<string, number>();
  const opcoes: Adicional[] = [];
  const nomes = new Map<string, string>();
  const embalagens = new Set<string>();
  const ids = new Set<string>();
  const produtos: Produto[] = [];

  for (const pao of registros(loja.paes)) {
    if (idValido(pao.id)) estoque.set('pao:' + pao.id, numero(pao.estoque));
  }
  for (const ing of registros(loja.ingredientes)) {
    if (!idValido(ing.id) || estoque.has('ing:' + ing.id)) continue;
    estoque.set('ing:' + ing.id, ing.semEstoque === true ? Infinity : numero(ing.estoque));
    const nome = texto(ing.nome, 120);
    if (nome) nomes.set(String(ing.id), nome);
    const preco = centavos(ing.precoExtra);
    const embalagem = /^(?:c )?embalage(?:m|ns)$/.test(normalizar(ing.categoria));
    if (embalagem) embalagens.add(String(ing.id));
    if (!embalagem && nome && preco && unidadeDeAdicional(ing) &&
      (CATEGORIAS_ADICIONAIS.has(normalizar(ing.categoria)) || NOME_ADICIONAL.test(normalizar(nome)))) {
      opcoes.push({ id: 'ing_' + ing.id, nome, preco });
    }
  }

  for (const registro of registros(loja.produtos)) {
    const id = registro.id;
    const nome = texto(registro.nome, 120);
    const categoria = texto(registro.categoria, 70);
    const preco = centavos(registro.preco);
    if (!idValido(id) || ids.has(id) || id.startsWith('ing_') || registro.isIng ||
      registro.ativo === false || registro.catalogoAtivo === false || !nome || !preco ||
      !secaoPublica(categoria, nome)) continue;
    ids.add(id);
    const refeicao = registro.tipoCadastro === 'refeicao';
    const comPao = !refeicao && idValido(registro.pao);
    const insumos = new Map<string, number>();
    const hamburguer = comPao && /^hamburguer(?:es)?(?: |$)/.test(normalizar(categoria));
    if (!refeicao) {
      for (const [ingrediente, regra] of Object.entries(objeto(registro.ingredientes))) {
        const quantidade = numero(regra);
        if (quantidade > 0) insumos.set('ing:' + ingrediente, quantidade);
      }
    }
    if (comPao) {
      insumos.set('pao:' + registro.pao, 1);
    } else if (!refeicao || numero(registro.rendimentoLote) > 0) {
      estoque.set('prod:' + id, numero(registro.estoque));
      insumos.set('prod:' + id, 1);
    }
    const quantidadeDisponivel = quantidadeDisponivelBase(estoque, insumos);
    if (quantidadeDisponivel === 0) continue;

    const adicionais = comPao ? opcoes.flatMap((opcao) => {
      const chave = 'ing:' + opcao.id.slice(4);
      const consumo = (insumos.get(chave) ?? 0) + 1;
      const limite = Math.min(quantidadeDisponivel ?? Infinity, saldoDisponivel(estoque, chave) / consumo);
      const disponiveis = quantidadePublica(limite);
      return disponiveis === 0 ? [] : [{ ...opcao, quantidadeDisponivel: disponiveis }];
    }) : [];
    // Utilidades não herdam publicidade de uma seção restrita.
    const utilidade = UTILIDADE.test(normalizar(nome));
    const imagem = utilidade ? undefined : fotoPublica(registro.imagem, origemFotos);
    const publico: ProdutoPublico = {
      id, nome, categoria: utilidade ? 'Utilidades' : categoria,
      descricao: utilidade ? '' : texto(registro.peso || registro.descricao, 180),
      preco, quantidadeDisponivel, adicionais,
    };
    if (imagem) publico.imagem = imagem;
    if (hamburguer) {
      publico.receita = [...insumos].flatMap(([chave, quantidade]) => {
        const id = chave.slice(4);
        const nome = chave.startsWith('ing:') && !embalagens.has(id) && nomes.get(id);
        return nome ? [{ id, nome, quantidade }] : [];
      });
      if (registro.vegetariano === true) publico.vegetariano = true;
    }
    if (!refeicao && !registro.pao && insumos.size === 1 &&
      ['un', 'unidade', 'unidades'].includes(normalizar(registro.unidade ?? registro.unid ?? (tamanhoFardo(registro.unidadesPorFardo) ? 'un' : '')))) publico.vendaDireta = true;
    if (publico.vendaDireta && tamanhoFardo(registro.unidadesPorFardo)) {
      publico.unidadesPorFardo = registro.unidadesPorFardo;
    }
    produtos.push({ publico, insumos });
  }
  return { produtos, estoque };
}

function tamanhoFardo(valor: unknown): valor is number {
  return typeof valor === 'number' && Number.isSafeInteger(valor) && valor >= 2 && valor <= 9999;
}

export function lerItens(entrada: unknown): ItemSolicitado[] {
  const invalido = () => new Falha('Confira os itens e as quantidades do pedido.', 400, 'ITENS_INVALIDOS');
  if (!Array.isArray(entrada) || !entrada.length || entrada.length > 30) throw invalido();
  const itens = new Map<string, ItemSolicitado>();
  for (const registro of entrada) {
    const { produtoId, quantidade, adicionais, reducoes, fardo } = objeto(registro);
    if (!idValido(produtoId) || typeof quantidade !== 'number' || !Number.isSafeInteger(quantidade) ||
      quantidade < 1 || quantidade > MAXIMO_TOTAL_CENTAVOS || !Array.isArray(adicionais) || adicionais.length > 8 ||
      !adicionais.every(idValido) || (reducoes === undefined && new Set(adicionais).size !== adicionais.length)) throw invalido();
    if (fardo !== undefined && (!tamanhoFardo(fardo) || adicionais.length || reducoes !== undefined)) throw invalido();
    if (reducoes !== undefined && (!reducoes || typeof reducoes !== 'object' || Array.isArray(reducoes))) throw invalido();
    const entradas = Object.entries(objeto(reducoes)).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    if (entradas.length > 40 || entradas.some(([id, qtd]) =>
      !idValido(id) || typeof qtd !== 'number' || !Number.isSafeInteger(qtd) || qtd < 1 ||
      adicionais.includes('ing_' + id))) throw invalido();
    const cortes = Object.fromEntries(entradas) as Record<string, number>;
    const selecionados = [...adicionais].sort();
    const chave = JSON.stringify([produtoId, selecionados, reducoes === undefined ? null : cortes, fardo]);
    const somada = quantidade + (itens.get(chave)?.quantidade ?? 0);
    if (somada > MAXIMO_TOTAL_CENTAVOS) throw invalido();
    const item: ItemSolicitado = { produtoId, quantidade: somada, adicionais: selecionados };
    if (reducoes !== undefined) item.reducoes = cortes;
    if (tamanhoFardo(fardo)) item.fardo = fardo;
    itens.set(chave, item);
  }
  return [...itens].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, item]) => item);
}

export function cotar(catalogo: Catalogo, itens: ItemSolicitado[], totalEsperado: number) {
  const alterado = () => new Falha('O preço ou a disponibilidade mudou. Confira o carrinho e tente novamente.', 409, 'CATALOGO_ALTERADO');
  const produtos = new Map(catalogo.produtos.map((item) => [item.publico.id, item]));
  const necessario = new Map<string, number>();
  const somar = (chave: string, quantidade: number) => necessario.set(chave, (necessario.get(chave) ?? 0) + quantidade);
  const semControle = new Map<string, number>();
  const estoqueAlterado = () => new Falha('A quantidade disponível mudou. Confira sua sacola.', 409, 'ESTOQUE_ALTERADO');
  let total = 0;
  const precificados = itens.map((item): ItemCotado => {
    const produto = produtos.get(item.produtoId);
    if (!produto) throw estoqueAlterado();
    if (item.fardo && item.fardo !== produto.publico.unidadesPorFardo) {
      throw new Falha('O tamanho do fardo mudou. Escolha o fardo novamente.', 409, 'FARDO_ALTERADO');
    }
    const unidadesPorItem = item.fardo ?? 1;
    if (produto.publico.quantidadeDisponivel === null) {
      const unidades = (semControle.get(item.produtoId) ?? 0) + item.quantidade;
      if (unidades > 100) throw new Falha('O limite para este produto é de 100 unidades.', 400, 'ITENS_INVALIDOS');
      semControle.set(item.produtoId, unidades);
    }
    const consumo = new Map(produto.insumos);
    if (item.reducoes && !produto.publico.receita) throw alterado();
    const reducoes = Object.entries(item.reducoes ?? {}).map(([id, qtd]) => {
      const base = produto.publico.receita?.find(ing => ing.id === id);
      if (!base || qtd > Math.ceil(base.quantidade)) throw alterado();
      const reduzido = Math.min(base.quantidade, qtd);
      consumo.set('ing:' + id, base.quantidade - reduzido);
      return { id, nome: base.nome, quantidade: reduzido };
    });
    const adicionais = item.adicionais.map((id) => {
      const extra = produto.publico.adicionais.find((opcao) => opcao.id === id);
      if (!extra) throw estoqueAlterado();
      const chave = 'ing:' + id.slice(4);
      consumo.set(chave, (consumo.get(chave) ?? 0) + 1);
      return { id, nome: extra.nome, preco: extra.preco };
    });
    for (const [chave, quantidade] of consumo) {
      if (quantidade > 0) somar(chave, quantidade * item.quantidade * unidadesPorItem);
    }
    const { id: produtoId, nome } = produto.publico;
    const preco = produto.publico.preco * unidadesPorItem;
    total += item.quantidade * (preco + adicionais.reduce((soma, item) => soma + item.preco, 0));
    const cotado: ItemCotado = { produtoId, nome, quantidade: item.quantidade, preco, adicionais };
    if (item.fardo) cotado.fardo = item.fardo;
    if (item.reducoes) {
      const receita = Object.fromEntries([...consumo].filter(([chave, qtd]) => chave.startsWith('ing:') && qtd > 0)
        .map(([chave, qtd]) => [chave.slice(4), qtd]));
      const pao = [...consumo.keys()].find(chave => chave.startsWith('pao:'))!;
      cotado.montagem = { reducoes, receita, pao: pao.slice(4) };
    }
    return cotado;
  });
  if ([...necessario].some(([chave, quantidade]) => !disponivel(catalogo.estoque, chave, quantidade))) throw estoqueAlterado();
  if (total !== totalEsperado) throw alterado();
  const linhas=precificados.flatMap(item=>{
    const combo=produtos.get(item.produtoId)?.combo;
    return combo ? distribuir(item,combo,produtos) : [item];
  });
  return { itens: linhas, total, consumo: Object.fromEntries(necessario) };
}

type Parte = { id:string; q:number };
type Oferta = { nome:string; preco:number; ativo:boolean; partes:Parte[]; foto:string };
type Combo = Oferta & { id:string; versao:string };

export function validarOferta(valor:unknown): Oferta {
  const {nome, preco, ativo, partes, foto=''} = objeto(valor);
  const erro = () => new Falha('Confira nome, preço, foto e componentes distintos.',400,'COMBO_INVALIDO');
  if (typeof nome!=='string' || !nome.trim() || nome.length>60 || !secaoPublica('Combo',nome) ||
      typeof preco!=='number' || !Number.isSafeInteger(preco) || preco<1 || preco>MAXIMO_PRECO_CENTAVOS ||
      typeof ativo!=='boolean' || !Array.isArray(partes) || partes.length<2 || partes.length>8 ||
      typeof foto!=='string' || foto.length>12000 || (foto && !/^data:image\/jpeg;base64,[a-zA-Z0-9+/]+={0,2}$/.test(foto))) throw erro();
  const ids=new Set();
  return {nome:nome.trim(),preco,ativo,foto,partes:partes.map(p=>{
    const {id,q}=objeto(p);
    if (!idValido(id) || ids.has(id) || typeof q!=='number' || !Number.isInteger(q) || q<1 || q>99) throw erro();
    ids.add(id);
    return {id,q};
  })};
}

export function incluirCombos(catalogo:Catalogo, ofertas:unknown) {
  const base=new Map(catalogo.produtos.map(p=>[p.publico.id,p.publico]));
  for (const c of (Array.isArray(ofertas)?ofertas:[]) as Combo[]) {
    const id='combo_'+c.versao;
    if (!c.ativo || base.has(id) || !secaoPublica('Combo',c.nome) ||
        !c.partes.every(p=>base.get(p.id)?.vendaDireta)) continue;
    const insumos=new Map(c.partes.map(p=>['prod:'+p.id,p.q]));
    const saldo=quantidadeDisponivelBase(catalogo.estoque,insumos);
    if (!saldo) continue;
    const separado=c.partes.reduce((s,p)=>s+base.get(p.id)!.preco*p.q,0);
    const descricao=c.partes.map(p=>p.q+' × '+base.get(p.id)!.nome).join(' + ');
    const reais=(n:number)=>'R$ '+(n/100).toFixed(2).replace('.',',');
    const economia=separado>c.preco?' · Avulsos '+reais(separado)+' · Economize '+reais(separado-c.preco):'';
    catalogo.produtos.push({combo:c,insumos,publico:{id,nome:c.nome,categoria:'Combos',preco:c.preco,
      descricao:descricao+economia,quantidadeDisponivel:saldo,adicionais:[],vendaDireta:true,
      partes:c.partes,imagem:c.foto || undefined,fotos:c.foto?[]:c.partes.map(p=>base.get(p.id)!.imagem || '').filter(Boolean)}});
  }
  return catalogo;
}

// Rateio inteiro por unidade. No máximo duas linhas por componente.
function distribuir(item:ItemCotado,c:Combo,produtos:Map<string,Produto>):ItemCotado[] {
  const unidades=c.partes.reduce((s,p)=>s+p.q,0);
  const base=Math.floor(c.preco/unidades);
  let resto=c.preco%unidades;
  const combo={id:c.id,versao:c.versao,nome:c.nome,preco:c.preco,quantidade:item.quantidade,partes:c.partes};
  return c.partes.flatMap(p=>{
    const mais=Math.min(resto,p.q);
    resto-=mais;
    return [p.q-mais,mais].flatMap((q,i)=>q?[{produtoId:p.id,nome:produtos.get(p.id)!.publico.nome,
      quantidade:item.quantidade*q,preco:base+i,adicionais:[],combo}]:[]);
  });
}
