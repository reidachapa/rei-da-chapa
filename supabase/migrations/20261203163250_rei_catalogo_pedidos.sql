-- Pedidos do catálogo aguardam atendimento em uma fila privada.
create schema if not exists app_internal;

create table app_internal.rei_catalogo_pedidos (
  id uuid primary key,
  referencia text not null unique default upper(left(replace(gen_random_uuid()::text, '-', ''), 12)),
  assinatura text not null check (assinatura ~ '^[0-9a-f]{64}$'),
  itens jsonb not null check (jsonb_typeof(itens) = 'array'),
  total integer not null check (total between 1 and 2000000),
  criado_em timestamptz not null default now(),
  estado text not null default 'pendente'
    check (estado in ('pendente', 'em_atendimento', 'entregue_ao_pdv')),
  token uuid,
  expira_em timestamptz,
  check ((estado = 'em_atendimento') = (expira_em is not null)),
  check (estado <> 'em_atendimento' or token is not null)
);

create index rei_catalogo_pedidos_abertos
  on app_internal.rei_catalogo_pedidos (criado_em, id)
  where estado in ('pendente', 'em_atendimento');

create table app_internal.rei_catalogo_limites (
  faixa timestamptz not null,
  fonte text not null check (fonte = 'global' or fonte ~ '^[0-9a-f]{64}$'),
  usados integer not null check (usados > 0),
  primary key (faixa, fonte)
);

create table app_internal.rei_catalogo_configuracao (
  unico boolean primary key default true check (unico),
  ativo boolean not null default false
);

insert into app_internal.rei_catalogo_configuracao default values;

alter table app_internal.rei_catalogo_pedidos enable row level security;
alter table app_internal.rei_catalogo_limites enable row level security;
alter table app_internal.rei_catalogo_configuracao enable row level security;
revoke all on table app_internal.rei_catalogo_pedidos, app_internal.rei_catalogo_limites, app_internal.rei_catalogo_configuracao
  from public, anon, authenticated;
grant usage on schema app_internal to service_role;
grant select, insert, update on app_internal.rei_catalogo_pedidos to service_role;
grant select, insert, update, delete on app_internal.rei_catalogo_limites to service_role;
grant select, update on app_internal.rei_catalogo_configuracao to service_role;

create function app_internal.rei_catalogo_recibo(
  p_pedido app_internal.rei_catalogo_pedidos,
  p_incluir_token boolean
)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select jsonb_build_object(
    'id', p_pedido.id,
    'referencia', p_pedido.referencia,
    'itens', p_pedido.itens,
    'total', p_pedido.total,
    'criadoEm', p_pedido.criado_em,
    'status', case when p_pedido.expira_em <= now() then 'pendente' else p_pedido.estado end
  ) ||
  case when p_pedido.expira_em > now() then
    jsonb_build_object('claimExpiraEm', p_pedido.expira_em)
  else '{}'::jsonb end ||
  case when p_incluir_token then
    jsonb_build_object('claimToken', p_pedido.token)
  else '{}'::jsonb end;
$$;

create function public.rei_catalogo_fila(p_acao text, p_dados jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_pedido app_internal.rei_catalogo_pedidos%rowtype;
  v_id uuid;
  v_token uuid;
  v_assinatura text;
  v_fonte text;
  v_faixa timestamptz;
  v_versao timestamptz;
  v_total integer;
  v_registrado boolean;
  v_ativo boolean;
  v_pausa constant jsonb := jsonb_build_object(
    'code', 'CATALOGO_PAUSADO', 'message', 'O cardápio está temporariamente pausado.', 'status', 503
  );
begin
  if p_acao = 'settings' then
    select ativo into v_ativo from app_internal.rei_catalogo_configuracao where unico;
    return jsonb_build_object('ativo', coalesce(v_ativo, false));
  end if;
  if p_acao = 'setActive' then
    if jsonb_typeof(p_dados -> 'ativo') is distinct from 'boolean' then
      return jsonb_build_object('code', 'CONFIGURACAO_INVALIDA', 'message', 'Informe se o cardápio deve ficar ativo.', 'status', 400);
    end if;
    update app_internal.rei_catalogo_configuracao
    set ativo = (p_dados ->> 'ativo')::boolean where unico
    returning ativo into v_ativo;
    return jsonb_build_object('ativo', coalesce(v_ativo, false));
  end if;
  if p_acao = 'snapshot' then
    select ativo into v_ativo from app_internal.rei_catalogo_configuracao where unico;
    if not coalesce(v_ativo, false) then return v_pausa; end if;
    return (
      select jsonb_build_object(
        'versao', e.atualizado_em,
        'dados', jsonb_build_object(
          'porLoja', jsonb_build_object('l1', jsonb_build_object(
            'produtos', coalesce(e.dados #> '{porLoja,l1,produtos}', '[]'::jsonb),
            'ingredientes', coalesce(e.dados #> '{porLoja,l1,ingredientes}', '[]'::jsonb),
            'paes', coalesce(e.dados #> '{porLoja,l1,paes}', '[]'::jsonb)
          )),
          'categoriasPDVOcultas', coalesce(e.dados -> 'categoriasPDVOcultas', '[]'::jsonb)
        )
      )
      from public.estado e
      where e.id = 'atual'
    );
  end if;
  if p_acao = 'list' then
    return (
      select coalesce(jsonb_agg(r.recibo order by r.criado_em, r.id), '[]'::jsonb)
      from (
        select p.criado_em, p.id, app_internal.rei_catalogo_recibo(p, false) as recibo
        from app_internal.rei_catalogo_pedidos p
        where p.estado in ('pendente', 'em_atendimento')
        order by p.criado_em, p.id
        limit 100
      ) r
    );
  end if;

  if p_acao is null or p_acao not in ('replay', 'create', 'claim', 'release', 'complete') then
    return jsonb_build_object('code', 'ACAO_INVALIDA', 'message', 'Ação inválida.', 'status', 400);
  end if;
  v_id := (p_dados ->> 'id')::uuid;
  if v_id is null then
    return jsonb_build_object('code', 'IDENTIFICADOR_INVALIDO', 'message', 'Identificador de pedido inválido.', 'status', 400);
  end if;

  if p_acao in ('replay', 'create') then
    v_assinatura := p_dados ->> 'assinatura';
    if p_acao = 'create' then
      -- Retentativas simultâneas do mesmo pedido compartilham uma única criação.
      perform pg_advisory_xact_lock(hashtextextended(v_id::text, 0));
    end if;
    select * into v_pedido from app_internal.rei_catalogo_pedidos where id = v_id;
    if found then
      if v_pedido.assinatura is distinct from v_assinatura then
        return jsonb_build_object('code', 'REQUISICAO_CONFLITANTE', 'message', 'Este identificador já pertence a outro carrinho.', 'status', 409);
      end if;
      return app_internal.rei_catalogo_recibo(v_pedido, false);
    end if;
    if p_acao = 'replay' then return null; end if;

    -- A pausa espera a conclusão das criações em curso, e novas criações leem o valor atualizado.
    select ativo into v_ativo from app_internal.rei_catalogo_configuracao where unico for share;
    if not coalesce(v_ativo, false) then return v_pausa; end if;

    v_total := (p_dados ->> 'total')::integer;
    v_fonte := p_dados ->> 'fonte';
    if v_assinatura is null or v_assinatura !~ '^[0-9a-f]{64}$' or
       v_fonte is null or v_fonte !~ '^[0-9a-f]{64}$' or v_total is null or
       v_total not between 1 and 2000000 or jsonb_typeof(p_dados -> 'itens') is distinct from 'array' then
      return jsonb_build_object('code', 'ITENS_INVALIDOS', 'message', 'Confira os itens e as quantidades do pedido.', 'status', 400);
    end if;

    -- A cotação foi feita na Edge Function com esta mesma versão do estoque.
    select atualizado_em into v_versao from public.estado where id = 'atual' for share;
    if v_versao is null or v_versao is distinct from (p_dados ->> 'versao')::timestamptz then
      return jsonb_build_object('code', 'CATALOGO_DESATUALIZADO', 'message', 'O catálogo mudou. Confira o carrinho.', 'status', 409);
    end if;

    -- Limites atômicos por janela, com teto global inclusive se a origem variar.
    v_faixa := date_bin(interval '10 minutes', now(), '2000-01-01T00:00:00Z'::timestamptz);
    insert into app_internal.rei_catalogo_limites as l (faixa, fonte, usados)
    values (v_faixa, 'global', 1)
    on conflict (faixa, fonte) do update set usados = l.usados + 1 where l.usados < 120;
    if not found then
      return jsonb_build_object('code', 'LIMITE_PEDIDOS', 'message', 'Há muitos pedidos agora. Aguarde alguns minutos e tente de novo.', 'status', 429);
    end if;
    insert into app_internal.rei_catalogo_limites as l (faixa, fonte, usados)
    values (v_faixa, v_fonte, 1)
    on conflict (faixa, fonte) do update set usados = l.usados + 1 where l.usados < 6;
    if not found then
      -- Uma origem limitada não consome a cota geral da loja.
      update app_internal.rei_catalogo_limites
      set usados = usados - 1 where faixa = v_faixa and fonte = 'global';
      return jsonb_build_object('code', 'LIMITE_PEDIDOS', 'message', 'Você enviou vários pedidos. Aguarde alguns minutos e tente de novo.', 'status', 429);
    end if;
    if random() < 0.03 then
      delete from app_internal.rei_catalogo_limites
      where (faixa, fonte) in (
        select faixa, fonte from app_internal.rei_catalogo_limites
        where faixa < now() - interval '1 hour'
        limit 500 for update skip locked
      );
    end if;

    insert into app_internal.rei_catalogo_pedidos (id, assinatura, itens, total)
    values (v_id, v_assinatura, p_dados -> 'itens', v_total)
    returning * into v_pedido;
    return app_internal.rei_catalogo_recibo(v_pedido, false);
  end if;

  v_token := (p_dados ->> 'claimToken')::uuid;
  select * into v_pedido from app_internal.rei_catalogo_pedidos where id = v_id for update;
  if not found then
    return jsonb_build_object('code', 'PEDIDO_NAO_ENCONTRADO', 'message', 'Pedido não encontrado.', 'status', 404);
  end if;
  if p_acao = 'claim' then
    if v_pedido.estado = 'entregue_ao_pdv' then
      return jsonb_build_object('code', 'JA_REGISTRADO', 'message', 'Este pedido já foi registrado no PDV.', 'status', 409);
    end if;
    if v_pedido.estado = 'em_atendimento' and v_pedido.expira_em > now() and v_pedido.token is distinct from v_token then
      return jsonb_build_object('code', 'PEDIDO_EM_ATENDIMENTO', 'message', 'Este pedido está em atendimento em outro aparelho.', 'status', 409);
    end if;
  elsif v_token is null or v_pedido.token is distinct from v_token then
    return jsonb_build_object('code', 'PEDIDO_EM_ATENDIMENTO', 'message', 'Este atendimento não está mais aberto neste aparelho.', 'status', 409);
  end if;
  if p_acao = 'release' then
    if v_pedido.estado = 'entregue_ao_pdv' then
      return jsonb_build_object('code', 'JA_REGISTRADO', 'message', 'Este pedido já foi registrado no PDV.', 'status', 409);
    end if;
    update app_internal.rei_catalogo_pedidos
    set estado = 'pendente', expira_em = null where id = v_id;
    return jsonb_build_object('ok', true);
  end if;
  if p_acao = 'complete' then
    if v_pedido.estado = 'entregue_ao_pdv' then return jsonb_build_object('ok', true); end if;
    if v_pedido.estado <> 'em_atendimento' then
      return jsonb_build_object('code', 'PEDIDO_EM_ATENDIMENTO', 'message', 'Este atendimento foi liberado.', 'status', 409);
    end if;
  end if;

  select exists (
    select from public.estado e
    where e.id = 'atual' and (
      e.dados #> '{porLoja,l1,pedidos}' @> jsonb_build_array(jsonb_build_object('id', v_id::text)) or
      e.dados #> '{porLoja,l1,historico}' @> jsonb_build_array(jsonb_build_object('id', v_id::text))
    )
  ) into v_registrado;
  if v_registrado then
    update app_internal.rei_catalogo_pedidos
    set estado = 'entregue_ao_pdv', expira_em = null where id = v_id;
    if p_acao = 'complete' then return jsonb_build_object('ok', true); end if;
    return jsonb_build_object('code', 'JA_REGISTRADO', 'message', 'Este pedido já foi registrado no PDV.', 'status', 409);
  end if;
  if p_acao = 'complete' then
    return jsonb_build_object('code', 'PDV_NAO_CONFIRMADO', 'message', 'O PDV ainda não confirmou a gravação deste pedido.', 'status', 409);
  end if;
  update app_internal.rei_catalogo_pedidos
  set estado = 'em_atendimento',
      token = coalesce(v_token, gen_random_uuid()),
      expira_em = now() + interval '30 minutes'
  where id = v_id returning * into v_pedido;
  return app_internal.rei_catalogo_recibo(v_pedido, true);
end;
$$;

revoke all on function app_internal.rei_catalogo_recibo(app_internal.rei_catalogo_pedidos, boolean) from public, anon, authenticated;
revoke all on function public.rei_catalogo_fila(text, jsonb) from public, anon, authenticated;
grant execute on function app_internal.rei_catalogo_recibo(app_internal.rei_catalogo_pedidos, boolean) to service_role;
grant execute on function public.rei_catalogo_fila(text, jsonb) to service_role;
