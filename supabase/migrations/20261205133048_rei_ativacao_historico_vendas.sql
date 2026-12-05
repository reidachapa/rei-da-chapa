-- Esta migração instala as operações administrativas. Nenhum dado é movido aqui.
-- Ativar: select app_internal.rei_ativar_historico_vendas();
-- Reverter: select app_internal.rei_reverter_historico_vendas();

create sequence app_internal.rei_historico_epocas;
revoke all on sequence app_internal.rei_historico_epocas from public, anon, authenticated, service_role;

create function app_internal.rei_historico_legado(p_dados jsonb)
returns table (loja_id text, pedido_id text, dados jsonb, ordem bigint)
language sql immutable strict security invoker set search_path = '' as $$
  select l.key, p.item ->> 'id', p.item, p.ordem
  from jsonb_each(p_dados -> 'porLoja') l
  cross join lateral jsonb_array_elements(coalesce(l.value -> 'historico', '[]'::jsonb)) with ordinality p(item, ordem);
$$;
revoke all on function app_internal.rei_historico_legado(jsonb) from public, anon, authenticated, service_role;

create function app_internal.rei_ativar_historico_vendas()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_dados jsonb;
  v_revisao bigint;
  v_base timestamptz;
  v_confirmado_em timestamptz;
  v_total bigint;
begin
  select e.dados, e.rei_historico_revisao, e.atualizado_em into strict v_dados, v_revisao, v_base
    from public.estado e where e.id = 'atual' for update;
  if v_revisao is not null then
    raise exception 'O histórico de vendas já está separado.' using errcode = '55000';
  end if;
  if jsonb_typeof(v_dados -> 'porLoja') is distinct from 'object' then
    raise exception 'O estado atual não contém o histórico por loja. Revise o formato antes de ativar.' using errcode = '22023';
  end if;
  if (v_dados ? 'historico' and v_dados -> 'historico' <> '[]'::jsonb) or exists (
    select from jsonb_each(v_dados -> 'porLoja') l
    where jsonb_typeof(l.value) <> 'object' or (l.value ? 'historico' and jsonb_typeof(l.value -> 'historico') <> 'array')
  ) then
    raise exception 'Existe histórico fora do formato esperado. Revise antes de ativar.' using errcode = '22023';
  end if;

  if exists (select from app_internal.rei_historico_legado(v_dados) p
    where jsonb_typeof(p.dados) <> 'object' or coalesce(jsonb_typeof(p.dados -> 'id'), '') not in ('string', 'number')
      or coalesce(length(btrim(p.pedido_id)), 0) = 0 or length(p.pedido_id) > 160
      or length(btrim(p.loja_id)) = 0 or length(p.loja_id) > 120) then
    raise exception 'Uma venda antiga não tem identificador válido. Revise os registros antes de ativar.' using errcode = '22023';
  end if;
  if exists (select from app_internal.rei_historico_legado(v_dados) p
    group by p.loja_id, p.pedido_id having count(*) > 1) then
    raise exception 'Há identificadores duplicados na mesma loja. Revise antes de ativar.' using errcode = '23505';
  end if;

  -- Rev maior que todos os dados e que uma ativação anterior, mesmo sem vendas.
  select greatest(nextval('app_internal.rei_historico_epocas'), coalesce(max(h.revisao), 0) + 1)
    into v_revisao from app_internal.rei_vendas_historico h;
  perform setval('app_internal.rei_historico_epocas', v_revisao);
  v_confirmado_em := greatest(clock_timestamp(), v_base + interval '1 microsecond');

  -- Após um rollback, registra na nova revisão exclusões feitas no legado.
  update app_internal.rei_vendas_historico h set dados = null, revisao = v_revisao, atualizado_em = v_confirmado_em
  where h.dados is not null;
  insert into app_internal.rei_vendas_historico (loja_id, pedido_id, dados, revisao, atualizado_em)
  select p.loja_id, p.pedido_id, p.dados, v_revisao, v_confirmado_em from app_internal.rei_historico_legado(v_dados) p
  order by p.loja_id, p.ordem
  on conflict (loja_id, pedido_id) do update
    set dados = excluded.dados, revisao = excluded.revisao, atualizado_em = excluded.atualizado_em, ordem = excluded.ordem;

  select count(*) into v_total from app_internal.rei_historico_legado(v_dados);
  if v_total <> (select count(*) from app_internal.rei_vendas_historico h where h.dados is not null)
     or exists (select from app_internal.rei_historico_legado(v_dados) p
       left join app_internal.rei_vendas_historico h on h.loja_id = p.loja_id and h.pedido_id = p.pedido_id
       where h.dados is distinct from p.dados) then
    raise exception 'A conferência das vendas falhou. Nenhum histórico foi removido.' using errcode = '23514';
  end if;

  update public.estado e set dados = app_internal.rei_estado_remover_historico(v_dados),
    atualizado_em = v_confirmado_em, rei_historico_revisao = v_revisao where e.id = 'atual';
  return jsonb_build_object('revisao', v_revisao, 'vendas', v_total, 'atualizado_em', v_confirmado_em);
end;
$$;

create function app_internal.rei_reverter_historico_vendas()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  v_dados jsonb;
  v_lojas jsonb;
  v_revisao bigint;
  v_base timestamptz;
  v_confirmado_em timestamptz;
begin
  select e.dados, e.rei_historico_revisao, e.atualizado_em into strict v_dados, v_revisao, v_base
    from public.estado e where e.id = 'atual' for update;
  if v_revisao is null then raise exception 'O histórico já está no formato legado.' using errcode = '55000'; end if;

  select coalesce(jsonb_object_agg(l.key, jsonb_set(l.value, '{historico}', coalesce((
    select jsonb_agg(h.dados order by h.ordem) from app_internal.rei_vendas_historico h
    where h.loja_id = l.key and h.dados is not null
  ), '[]'::jsonb))), '{}'::jsonb) into v_lojas from jsonb_each(v_dados -> 'porLoja') l;
  v_confirmado_em := greatest(clock_timestamp(), v_base + interval '1 microsecond');
  update public.estado e set dados = jsonb_set(v_dados, '{porLoja}', v_lojas),
    atualizado_em = v_confirmado_em, rei_historico_revisao = null where e.id = 'atual';
  return jsonb_build_object('revisao', null, 'atualizado_em', v_confirmado_em);
end;
$$;

revoke all on function app_internal.rei_ativar_historico_vendas(), app_internal.rei_reverter_historico_vendas()
  from public, anon, authenticated, service_role;
