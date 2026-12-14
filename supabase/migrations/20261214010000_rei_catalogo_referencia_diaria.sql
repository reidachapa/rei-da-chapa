-- O mesmo corte de 06h30 usado pelo caixa. A data é a da criação, inclusive em replay.
set local lock_timeout = '3s';

create function app_internal.rei_catalogo_dia_operacional(instante timestamptz)
returns date language sql immutable security invoker set search_path = '' as $$
  select (((instante at time zone 'America/Sao_Paulo') - interval '6 hours 30 minutes')::date);
$$;
revoke all on function app_internal.rei_catalogo_dia_operacional(timestamptz) from public, anon, authenticated;
grant execute on function app_internal.rei_catalogo_dia_operacional(timestamptz) to service_role;

create table app_internal.rei_catalogo_numeracao_diaria (
  dia date primary key,
  ultimo integer not null check (ultimo > 0)
);
alter table app_internal.rei_catalogo_numeracao_diaria enable row level security;
revoke all on app_internal.rei_catalogo_numeracao_diaria from public, anon, authenticated;
grant select, insert, update on app_internal.rei_catalogo_numeracao_diaria to service_role;

alter table app_internal.rei_catalogo_pedidos
  add column data_operacional date,
  add column numero_publico integer,
  add constraint rei_catalogo_referencia_diaria_valida check (
    (data_operacional is null and numero_publico is null)
    or (data_operacional is not null and numero_publico is not null and numero_publico > 0)
  );
create unique index rei_catalogo_referencia_diaria_unica
  on app_internal.rei_catalogo_pedidos (data_operacional, numero_publico) where numero_publico is not null;

create function app_internal.rei_catalogo_numerar_insercao()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  new.data_operacional := app_internal.rei_catalogo_dia_operacional(new.criado_em);
  insert into app_internal.rei_catalogo_numeracao_diaria as contador (dia, ultimo)
  values (new.data_operacional, 1)
  on conflict (dia) do update set ultimo = contador.ultimo + 1
  returning ultimo into new.numero_publico;
  return new;
end;
$$;
revoke all on function app_internal.rei_catalogo_numerar_insercao() from public, anon, authenticated;
grant execute on function app_internal.rei_catalogo_numerar_insercao() to service_role;
create trigger rei_catalogo_numerar_insercao before insert on app_internal.rei_catalogo_pedidos
  for each row execute function app_internal.rei_catalogo_numerar_insercao();

create or replace function app_internal.rei_catalogo_recibo(p_pedido app_internal.rei_catalogo_pedidos,p_incluir_token boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_internal.rei_catalogo_recibo_sem_tarifa(p_pedido,p_incluir_token) || coalesce(p_pedido.entrega_cotada,'{}')
    || case when p_pedido.numero_publico is not null then jsonb_build_object('referenciaPublica',
      jsonb_build_object('numero',p_pedido.numero_publico,'dataOperacional',p_pedido.data_operacional))
       else '{}'::jsonb end;
$$;

-- O checkout já valida a posse. Copie do banco também para PDVs abertos antes da publicação.
create or replace function app_internal.rei_catalogo_validar_checkout()
returns trigger language plpgsql security definer set search_path = '' as $$
declare venda jsonb; posicao bigint; fila app_internal.rei_catalogo_pedidos%rowtype;
begin
  for venda,posicao in select n,ord from jsonb_array_elements(new.dados #> '{porLoja,l1,pedidos}') with ordinality as itens(n,ord)
    where n ? 'catalogoReferencia' and not coalesce(
      old.dados #> '{porLoja,l1,pedidos}' @> jsonb_build_array(jsonb_build_object('id',n->'id')),false)
  loop
    if venda->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
    select * into fila from app_internal.rei_catalogo_pedidos where id=(venda->>'id')::uuid for update;
    if not found then continue; end if;
    if fila.estado <> 'em_atendimento' or fila.expira_em <= clock_timestamp()
       or (not (fila.posse_legada and not (venda ? 'catalogoPosse')) and
           venda->>'catalogoPosse' is distinct from md5(fila.token::text)) then
      raise exception 'CATALOGO_POSSE_ENCERRADA' using errcode='23514';
    end if;
    if fila.numero_publico is not null then
      new.dados := jsonb_set(new.dados, array['porLoja','l1','pedidos',(posicao-1)::text,'catalogoReferenciaPublica'],
        jsonb_build_object('numero',fila.numero_publico,'dataOperacional',fila.data_operacional));
    end if;
    update app_internal.rei_catalogo_pedidos set estado='entregue_ao_pdv', expira_em=null where id=fila.id;
  end loop;
  return new;
end;
$$;

-- Um PDV já aberto pode concluir a venda a partir da cópia que antecede a
-- resposta do checkout. O histórico separado recupera a mesma referência.
create function app_internal.rei_catalogo_referencia_no_historico()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare referencia jsonb;
begin
  if new.loja_id <> 'l1' or new.dados is null or not (new.dados ? 'catalogoReferencia')
     or new.pedido_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return new;
  end if;
  select jsonb_build_object('numero',p.numero_publico,'dataOperacional',p.data_operacional)
    into referencia
    from app_internal.rei_catalogo_pedidos p
    where p.id=new.pedido_id::uuid and p.numero_publico is not null and p.estado='entregue_ao_pdv';
  if found then
    new.dados := jsonb_set(new.dados,'{catalogoReferenciaPublica}',referencia);
  end if;
  return new;
end;
$$;
revoke all on function app_internal.rei_catalogo_referencia_no_historico() from public, anon, authenticated;
create trigger rei_catalogo_referencia_no_historico before insert or update of dados on app_internal.rei_vendas_historico
  for each row execute function app_internal.rei_catalogo_referencia_no_historico();
