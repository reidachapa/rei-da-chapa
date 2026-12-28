begin;
create table app_internal.rei_combos (
  id uuid primary key default gen_random_uuid(),
  versao uuid unique not null default gen_random_uuid(),
  oferta jsonb not null check(jsonb_typeof(oferta)='object')
);
revoke all on app_internal.rei_combos from public,anon,authenticated;
grant select,insert,update on app_internal.rei_combos to service_role;
alter function public.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_sem_combos;
alter function public.rei_catalogo_sem_combos(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  r jsonb;
  c app_internal.rei_combos;
  conflito constant jsonb := '{"code":"COMBO_ALTERADO","message":"Combo alterado. Atualize a lista.","status":409}';
begin
  -- A capacidade precisa estar presente no HTML e no módulo de pedidos.
  if p_acao in ('claim','renew','complete')
     and p_dados->'versaoCombo' is distinct from '1'::jsonb and exists (
       select from app_internal.rei_catalogo_pedidos p
       cross join lateral jsonb_array_elements(p.itens) item
       where p.id=(p_dados->>'id')::uuid and item ? 'combo'
     ) then
    return '{"status":409,"code":"PDV_DESATUALIZADO","message":"Atualize o PDV para atender pedidos com combo."}';
  end if;
  if p_acao='saveCombo' then
    if p_dados->>'id' is null then
      insert into app_internal.rei_combos(oferta) values(p_dados->'oferta') returning * into c;
    else
      update app_internal.rei_combos set oferta=p_dados->'oferta',versao=gen_random_uuid()
        where id=(p_dados->>'id')::uuid and versao=(p_dados->>'versao')::uuid returning * into c;
      if not found then return conflito; end if;
    end if;
    return c.oferta || jsonb_build_object('id',c.id,'versao',c.versao);
  end if;
  if p_acao='create' then
    for r in select distinct item->'combo' from jsonb_array_elements(p_dados->'itens') item
      where item ? 'combo' order by 1 loop
      perform 1 from app_internal.rei_combos where id=(r->>'id')::uuid
        and versao=(r->>'versao')::uuid and oferta->>'ativo'='true' for share;
      if not found then return conflito; end if;
    end loop;
  end if;
  -- Somente pedidos com combo. Usar o descarte existente para proteger
  -- vendas já registradas e atendimentos renovados durante a consulta.
  if p_acao in ('snapshot','list','claim','replay') then
    if p_acao='snapshot' then
      perform 1 from app_internal.rei_catalogo_selecao where unico for share;
    end if;
    for r in select jsonb_build_object('id',p.id)
      from app_internal.rei_catalogo_pedidos p
      where p.estado in ('pendente','em_atendimento')
        and case when p.estado='pendente' then p.criado_em+interval '60 minutes'
                 else p.expira_em end <= now()
        and exists(select from jsonb_array_elements(p.itens) i where i ? 'combo')
      order by p.id loop
      perform app_internal.rei_catalogo_sem_combos('discard',r);
    end loop;
  end if;
  if p_acao<>'combos' then
    r:=app_internal.rei_catalogo_sem_combos(p_acao,p_dados);
    if p_acao<>'snapshot' or r is null or r ? 'code' then return r; end if;
  end if;
  return coalesce(r,'{}') || jsonb_build_object('combos',(select coalesce(jsonb_agg(
    oferta || jsonb_build_object('id',id,'versao',versao) order by id),'[]')
    from app_internal.rei_combos where p_acao='combos' or oferta->>'ativo'='true'));
end $$;
revoke all on function public.rei_catalogo_fila(text,jsonb) from public,anon,authenticated;
grant execute on function public.rei_catalogo_fila(text,jsonb) to service_role;
commit;
