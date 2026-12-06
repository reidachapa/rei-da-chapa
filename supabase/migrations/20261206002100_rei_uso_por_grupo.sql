-- Cada tabela entra em uma única finalidade. A estimativa de conteúdo em estado
-- é um detalhamento separado, sem somar seu valor ao tamanho físico da tabela.
create function public.rei_uso_por_grupo()
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  tabelas jsonb;
  conteudo jsonb;
begin
  perform app_internal.rei_pdv_exigir_acesso(true);
  select jsonb_object_agg(grupo, bytes) into tabelas from (
    select case
      when n.nspname = 'public' and c.relname = 'estado' then 'estado'
      when n.nspname = 'app_internal' and c.relname = 'rei_vendas_historico' then 'historico'
      when starts_with(c.relname, 'rei_catalogo_') then 'catalogo'
      else 'outras'
    end as grupo, sum(pg_total_relation_size(c.oid))::bigint as bytes
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname in ('public','app_internal') and c.relkind in ('r','m')
    group by 1
  ) grupos;

  select jsonb_object_agg(grupo, bytes) into conteudo from (
    select case when id = 'atual' then 'atual'
      when starts_with(id,'backup_') then 'backups'
      when starts_with(id,'rascunho_compra_v1:') then 'rascunhos'
      else 'outros' end as grupo,
      coalesce(sum(pg_column_size(dados)),0)::bigint as bytes
    from public.estado group by 1
  ) grupos;
  return jsonb_build_object('tabelas',coalesce(tabelas,'{}'), 'conteudo',coalesce(conteudo,'{}'));
end;
$$;
revoke all on function public.rei_uso_por_grupo() from public, anon, authenticated, service_role;
grant execute on function public.rei_uso_por_grupo() to authenticated;
