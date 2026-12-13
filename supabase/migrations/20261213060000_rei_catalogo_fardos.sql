-- Um PDV anterior trataria fardos como unidades. Exija o novo leitor na fila.
alter function public.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_fila_sem_fardo;
alter function public.rei_catalogo_fila_sem_fardo(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
begin
  if p_acao in ('claim','renew') and p_dados->'versaoFardo' is distinct from '1'::jsonb and exists (
    select from app_internal.rei_catalogo_pedidos p cross join lateral jsonb_array_elements(p.itens) item
    where p.id=(p_dados->>'id')::uuid and item ? 'fardo'
  ) then
    return '{"status":409,"code":"PDV_DESATUALIZADO","message":"Atualize o PDV antes de abrir este pedido com fardo."}';
  end if;
  return app_internal.rei_catalogo_fila_sem_fardo(p_acao,p_dados);
end;
$$;
revoke all on function public.rei_catalogo_fila(text,jsonb) from public,anon,authenticated;
grant execute on function public.rei_catalogo_fila(text,jsonb) to service_role;
