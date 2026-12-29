import { telefoneBR } from './checkout.ts';

type Cliente = { id: string; nome: string; telefone: string; compartilhado?: boolean };
type Vinculo = { pedido: string; clienteId: string; gerente: string; criado: boolean };
type Resultado =
  | { estado: 'revisao'; motivo: string }
  | { estado: 'repetido'; vinculo: Vinculo }
  | { estado: 'confirmado'; vinculo: Vinculo; nova?: Cliente };
type Transacao = (resolver: (clientes: readonly Cliente[], anterior?: Vinculo) => Resultado) => Promise<Resultado>;

function telefone(valor: unknown) {
  try { return telefoneBR(valor); } catch { return null; }
}
function revisao(motivo: string): Resultado {
  return { estado: 'revisao', motivo };
}

// Sessão e pedido vêm do servidor. A transação deve reler as fichas sob
// bloqueio e persistir ficha e vínculo juntos apenas no estado confirmado.
export async function confirmarComprador(
  sessao: { perfil: string; id: string },
  pedido: { id: string; comprador: { nome: string; telefone: string } },
  decisao: Record<string, unknown>,
  transacao: Transacao,
): Promise<Resultado> {
  if (sessao.perfil !== 'gerente' || !sessao.id) throw new Error('Gerente obrigatório');
  const { comprador } = pedido;
  const numero = telefone(comprador.telefone);
  if (!pedido.id || decisao.conferi !== true) return revisao('Confira o remetente no WhatsApp');
  if (!numero || telefone(decisao.remetente) !== numero) return revisao('Remetente divergente');
  if (decisao.compartilhado !== false) return revisao('Verifique o uso compartilhado');
  return transacao((clientes, anterior) => {
    if (anterior) return { estado: 'repetido', vinculo: anterior };
    const fichas = clientes.filter(c => telefone(c.telefone) === numero);
    const ficha = fichas[0];
    if (fichas.length > 1 || ficha?.compartilhado) return revisao('Telefone compartilhado');
    if (ficha) {
      if (!ficha.id || decisao.acao !== 'vincular' || decisao.clienteId !== ficha.id ||
          decisao.mesmaPessoa !== true || clientes.filter(c => c.id === ficha.id).length !== 1) {
        return revisao('Confirme a identidade e a ficha correspondente');
      }
    } else if (decisao.acao !== 'criar' || decisao.clienteId !== undefined) {
      return revisao('Confirme a criação de uma nova ficha');
    }
    const clienteId = ficha ? ficha.id : crypto.randomUUID();
    const vinculo = { pedido: pedido.id, clienteId, gerente: sessao.id, criado: !ficha };
    return ficha ? { estado: 'confirmado', vinculo } : {
      estado: 'confirmado', vinculo, nova: { id: clienteId, nome: comprador.nome, telefone: numero },
    };
  });
}
