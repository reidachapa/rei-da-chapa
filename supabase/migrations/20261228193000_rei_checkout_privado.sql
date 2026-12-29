begin;
create table app_internal.rei_checkout_descartes(
 pedido uuid primary key references app_internal.rei_catalogo_pedidos(id),
 autor uuid not null, instante timestamptz not null default clock_timestamp()
);
alter table app_internal.rei_checkout_descartes enable row level security;
revoke all on app_internal.rei_checkout_descartes from public,anon,authenticated,service_role;
grant select,insert on app_internal.rei_checkout_descartes to service_role;
create table app_internal.rei_checkout_contatos(
 pedido uuid primary key references app_internal.rei_catalogo_pedidos(id) on delete cascade,
 retomada text,
 declarado jsonb not null check(jsonb_typeof(declarado)='object' and octet_length(declarado::text)<=2048),
 criado_em timestamptz not null default now()
);
create table app_internal.rei_checkout_retirada(
 unico boolean primary key default true check(unico), local_publico jsonb not null
);
create table app_internal.rei_checkout_controle(unico boolean primary key check(unico), ativo boolean not null);
insert into app_internal.rei_checkout_controle values(true,false);
alter table app_internal.rei_checkout_controle enable row level security;
alter table app_internal.rei_checkout_contatos enable row level security;
alter table app_internal.rei_checkout_retirada enable row level security;
revoke all on app_internal.rei_checkout_controle from public,anon,authenticated,service_role;
grant select on app_internal.rei_checkout_controle to service_role;
revoke all on app_internal.rei_checkout_contatos,app_internal.rei_checkout_retirada from public,anon,authenticated,service_role;
grant select,insert on app_internal.rei_checkout_contatos to service_role;
grant select,insert,update on app_internal.rei_checkout_retirada to service_role;
alter function public.rei_catalogo_fila(text,jsonb) rename to rei_fila_antes_checkout;
alter function public.rei_fila_antes_checkout(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r jsonb; ponto jsonb; anterior text;
begin
  if p_acao='history' then
    if not coalesce(p_dados @> '{"gerenteCheckout":true}',false) then
      return '{"status":403,"code":"ACESSO_NEGADO","message":"Acesso gerencial."}';
    end if;
    return (with pagina as (
      select p.criado_em,p.referencia,p.data_operacional,p.numero_publico,d.autor,d.instante,
        case when p.estado='entregue_ao_pdv' then 'Confirmado'
             when d.pedido is not null then 'Descartado'
             when p.estado='descartado' then 'Encerrado'
             else 'Expirado' end situacao
      from app_internal.rei_catalogo_pedidos p
      left join app_internal.rei_checkout_descartes d on d.pedido=p.id
      where (p.estado in ('descartado','entregue_ao_pdv')
        or (p.estado='pendente' and p.criado_em+interval '60 minutes'<=now())
        or (p.estado='em_atendimento' and p.expira_em<=now()))
      and (p_dados->>'antes' is null or (p.criado_em,p.referencia) <
        (select criado_em,referencia from app_internal.rei_catalogo_pedidos where referencia=p_dados->>'antes'))
      order by p.criado_em desc,p.referencia desc limit 31
    ) select jsonb_build_object('mais',(select count(*)>30 from pagina),
      'pedidos',coalesce(jsonb_agg(jsonb_build_object('referencia',referencia,'numero',numero_publico,
      'dia',data_operacional,'criadoEm',criado_em,'situacao',situacao,'autor',autor,'descartadoEm',instante)
      order by criado_em desc,referencia desc),'[]')) from (select * from pagina order by criado_em desc,referencia desc limit 30) x);
  end if;
  -- A fila anterior não reconhece createCheckout. Serializa a pausa com novas reservas.
  if p_acao='createCheckout' or (p_acao='create' and p_dados ? 'contato') then
    perform pg_advisory_xact_lock_shared(hashtextextended('rei:checkout:gate',0));
    if p_acao <> 'createCheckout' or jsonb_typeof(p_dados->'contato') is distinct from 'object'
       or not exists(select from app_internal.rei_checkout_controle where ativo) then
      return '{"status":409,"code":"CHECKOUT_INDISPONIVEL","message":"Atualize o catálogo antes de continuar."}';
    end if;
    p_acao:='create';
  end if;
  if p_acao='recoverCheckout' then
    -- Projeção mínima, sem dados de contato, itens ou token de posse.
    select case
      when p.estado in ('descartado','entregue_ao_pdv') then '{"estado":"encerrado"}'::jsonb
      when c.criado_em + interval '60 minutes' <= clock_timestamp() then '{"estado":"expirado"}'::jsonb
      else jsonb_build_object('estado','recebido','referencia',p.referencia,
        'referenciaPublica',app_internal.rei_catalogo_recibo(p,false)->'referenciaPublica',
        'modalidade',p.entrega_cotada->'modalidade','subtotalItens',p.entrega_cotada->'subtotalItens',
        'taxaEntrega',p.entrega_cotada->'taxaEntrega','totalComEntrega',p.entrega_cotada->'totalComEntrega')
      end into r
    from app_internal.rei_checkout_contatos c join app_internal.rei_catalogo_pedidos p on p.id=c.pedido
    where c.pedido=(p_dados->>'id')::uuid and c.retomada=p_dados->>'retomada';
    return coalesce(r,'{"estado":"ausente"}'::jsonb);
  end if;
  if p_acao in ('replay','create') and exists(
    select from app_internal.rei_checkout_contatos c join app_internal.rei_catalogo_pedidos p on p.id=c.pedido
    where c.pedido=(p_dados->>'id')::uuid and c.retomada is not null
      and (c.criado_em + interval '60 minutes' <= clock_timestamp() or p.estado in ('descartado','entregue_ao_pdv'))
  ) then
    return '{"code":"RETOMADA_ENCERRADA","status":409,"message":"Confira com a loja antes de repetir o pedido."}';
  end if;
  if p_acao='setPickup' then
    ponto:=jsonb_build_object('endereco',p_dados->>'endereco','maps',p_dados->>'maps');
    insert into app_internal.rei_checkout_retirada(local_publico) values(ponto)
      on conflict(unico) do update set local_publico=excluded.local_publico;
    return ponto;
  end if;
  if p_acao in ('claim','renew','discard') and exists(select from app_internal.rei_checkout_contatos where pedido=(p_dados->>'id')::uuid)
     and not (p_dados @> '{"gerenteCheckout":true}') then
    return '{"code":"CONFERIR_REMETENTE","status":403,"message":"Abra este pedido no caixa atualizado como gerente."}';
  end if;
  -- Mesmo ordenamento da fila. A limpeza de reservas pode ainda não ter rodado.
  if p_acao in ('claim','renew') and p_dados @> '{"gerenteCheckout":true}' then
    perform 1 from public.estado where id='atual' for share;
    perform 1 from app_internal.rei_catalogo_pedidos p
      join app_internal.rei_checkout_contatos c on c.pedido=p.id
      where p.id=(p_dados->>'id')::uuid for update of p;
    if found and exists(select from app_internal.rei_catalogo_pedidos p
      where p.id=(p_dados->>'id')::uuid and
        ((p.estado='pendente' and p.criado_em+interval '60 minutes'<=clock_timestamp())
          or (p.estado='em_atendimento' and coalesce(p.expira_em<=clock_timestamp(),true)))) then
      return '{"status":409,"code":"ATENDIMENTO_EXPIRADO","message":"Atendimento expirado. Atualize a fila."}';
    end if;
  end if;
  if p_acao='discard' then
    perform 1 from public.estado where id='atual' for share;
    select estado into anterior from app_internal.rei_catalogo_pedidos where id=(p_dados->>'id')::uuid for update;
    if p_dados->>'autor' is null then
      return '{"status":403,"code":"ACESSO_NEGADO","message":"Atualize o caixa antes de descartar."}';
    end if;
  end if;
  r:=app_internal.rei_fila_antes_checkout(p_acao,p_dados-'contato');
  if r is null or r ? 'code' then return r; end if;
  if p_acao='discard' and anterior in ('pendente','em_atendimento') and r @> '{"ok":true}' then
    insert into app_internal.rei_checkout_descartes(pedido,autor)
      values((p_dados->>'id')::uuid,(p_dados->>'autor')::uuid);
  elsif p_acao='list' then
    select coalesce(jsonb_agg(case when c.pedido is null then x else x || jsonb_build_object(
      'privado',true,'vencido',case when p.estado='pendente' then p.criado_em+interval '60 minutes'<=now()
        else p.expira_em<=now() end) end order by i),'[]') into r
    from jsonb_array_elements(r) with ordinality a(x,i)
    left join app_internal.rei_checkout_contatos c on c.pedido=(x->>'id')::uuid
    left join app_internal.rei_catalogo_pedidos p on p.id=c.pedido;
  end if;
  if p_acao='create' and p_dados ? 'contato' and r ? 'id' then
    insert into app_internal.rei_checkout_contatos(pedido,declarado,retomada)
      values((r->>'id')::uuid,p_dados->'contato',p_dados->>'retomada') on conflict(pedido) do nothing;
    if r->>'modalidade'='retirada' then
      select local_publico into ponto from app_internal.rei_checkout_retirada;
      update app_internal.rei_catalogo_pedidos
        set entrega_cotada=entrega_cotada||jsonb_build_object('retirada',ponto)
        where id=(r->>'id')::uuid and not (entrega_cotada ? 'retirada');
      select entrega_cotada into ponto from app_internal.rei_catalogo_pedidos where id=(r->>'id')::uuid;
      return r||ponto;
    end if;
  elsif p_acao in ('claim','renew') and p_dados @> '{"gerenteCheckout":true}' then
    select c.declarado into ponto from app_internal.rei_checkout_contatos c
      join app_internal.rei_catalogo_pedidos p on p.id=c.pedido
      where p.id=(r->>'id')::uuid and p.estado='em_atendimento'
        and p.token=(p_dados->>'claimToken')::uuid and p.expira_em>clock_timestamp();
    if found then return r||jsonb_build_object('comprador',ponto); end if;
  elsif p_acao='deliveryQuote' then
    select local_publico into ponto from app_internal.rei_checkout_retirada;
    return r||jsonb_build_object('retirada',ponto);
  end if;
  return r;
end $$;
revoke all on function public.rei_catalogo_fila(text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.rei_catalogo_fila(text,jsonb) to service_role;
commit;
