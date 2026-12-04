-- Keep the exposed RPC as invoker-only; privileged work stays in app_internal.
create or replace function app_internal.rei_cliente_excluir(p_cliente_id text, p_loja_id text)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_sessao jsonb;
  v_dados jsonb;
  v_loja jsonb;
  v_clientes jsonb;
  v_clientes_restantes jsonb;
  v_removidos integer := 0;
  v_agora timestamptz := clock_timestamp();
begin
  v_sessao := app_internal.rei_pdv_sessao();
  if coalesce(v_sessao ->> 'verificado', 'false') <> 'true'
    or coalesce(v_sessao ->> 'perfil', '') <> 'gerente' then
    raise exception using errcode = '42501', message = 'Somente o gerente pode excluir clientes.';
  end if;

  if nullif(btrim(coalesce(p_cliente_id, '')), '') is null
    or length(p_cliente_id) > 200
    or nullif(btrim(coalesce(p_loja_id, '')), '') is null
    or length(p_loja_id) > 100 then
    raise exception using errcode = '22023', message = 'Identificação do cliente ou da loja inválida.';
  end if;

  select estado.dados into v_dados
  from public.estado as estado
  where estado.id = 'atual'
  for update;

  if v_dados is null or jsonb_typeof(v_dados -> 'porLoja') <> 'object' then
    return jsonb_build_object('ok', false, 'mensagem', 'Não encontrei os dados da loja no servidor.');
  end if;

  v_loja := v_dados #> array['porLoja', p_loja_id];
  if jsonb_typeof(v_loja) <> 'object' then
    return jsonb_build_object('ok', false, 'mensagem', 'Não encontrei essa loja no servidor.');
  end if;

  v_clientes := v_loja -> 'clientes';
  if jsonb_typeof(v_clientes) = 'array' then
    select
      coalesce(jsonb_agg(cliente.valor order by cliente.ordem) filter (where coalesce(cliente.valor ->> 'id', '') <> p_cliente_id), '[]'::jsonb),
      (count(*) filter (where coalesce(cliente.valor ->> 'id', '') = p_cliente_id))::integer
    into v_clientes_restantes, v_removidos
    from jsonb_array_elements(v_clientes) with ordinality as cliente(valor, ordem);
  end if;

  if v_removidos = 0 then
    return jsonb_build_object('ok', false, 'mensagem', 'Não encontrei esse cliente nesta loja.');
  end if;

  v_loja := jsonb_set(v_loja, '{clientes}', v_clientes_restantes, true);
  v_dados := jsonb_set(v_dados, array['porLoja', p_loja_id], v_loja, true);

  update public.estado as estado
  set dados = v_dados, atualizado_em = v_agora
  where estado.id = 'atual';

  return jsonb_build_object('ok', true, 'removidos', v_removidos, 'atualizado_em', v_agora);
end;
$$;

grant usage on schema app_internal to authenticated;
revoke all on function app_internal.rei_cliente_excluir(text, text) from public, anon;
grant execute on function app_internal.rei_cliente_excluir(text, text) to authenticated;

create or replace function public.rei_cliente_excluir(p_cliente_id text, p_loja_id text)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app_internal.rei_cliente_excluir($1, $2);
$$;

revoke all on function public.rei_cliente_excluir(text, text) from public, anon;
grant execute on function public.rei_cliente_excluir(text, text) to authenticated;

