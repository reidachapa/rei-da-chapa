-- A conta confirmada no Supabase e o perfil ativo da equipe autorizam o PDV.
-- A sessão continua persistida pelo supabase-js com refresh token; TOTP não é obrigatório.
create or replace function app_internal.rei_pdv_sessao()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'exigido', coalesce((select exigido from app_internal.rei_pdv_configuracao where unico), true),
    'perfil', equipe.perfil,
    'verificado', equipe.perfil is not null
  )
  from (select auth.uid() as id) sessao
  left join (
    select e.usuario_id, e.perfil
    from app_internal.rei_pdv_equipe e join auth.users u on u.id = e.usuario_id
    where e.ativo and u.email_confirmed_at is not null and u.deleted_at is null
      and not coalesce(u.is_anonymous, false)
      and (u.banned_until is null or u.banned_until <= now())
  ) equipe on equipe.usuario_id = sessao.id;
$$;

-- A função é administrativa e permanece indisponível via PostgREST.
create or replace function app_internal.rei_pdv_exigir_login()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  lock table app_internal.rei_pdv_equipe in share row exclusive mode;
  if not exists (
    select
    from app_internal.rei_pdv_equipe e join auth.users u on u.id = e.usuario_id
    where e.ativo and e.perfil = 'gerente'
      and u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous, false)
      and (u.banned_until is null or u.banned_until <= now())
  ) then
    raise exception using errcode = '23514', message = 'Nenhum gerente ativo com e-mail confirmado.';
  end if;

  update app_internal.rei_pdv_configuracao set exigido = true where unico;
  revoke all on table public.estado, public.fila_impressao, public.fila_impressao_estacoes,
    app_internal.pedido_contadores, app_internal.pedido_reservas_numero from public, anon;
  revoke all on function public.reservar_numero_pedido(text, text), app_internal.reservar_numero_pedido(text, text),
    app_internal.sequencias_atuais_do_estado(text, date),
    public.fila_impressao_reservar_estacao(text, text, text, integer),
    public.fila_impressao_renovar_estacao(text, text, integer), public.fila_impressao_liberar_estacao(text, text),
    public.fila_impressao_proximo(text, text, integer), public.fila_impressao_finalizar(uuid, text, text, boolean, text),
    public.fila_impressao_reenviar(uuid, text, text),
    app_internal.fila_impressao_reservar_estacao(text, text, text, integer),
    app_internal.fila_impressao_renovar_estacao(text, text, integer), app_internal.fila_impressao_liberar_estacao(text, text),
    app_internal.fila_impressao_proximo(text, text, integer), app_internal.fila_impressao_finalizar(uuid, text, text, boolean, text),
    app_internal.fila_impressao_reenviar(uuid, text, text), public.rei_tamanho_banco_bytes(),
    public.rei_uso_fotos_catalogo(), app_internal.rei_uso_fotos_catalogo() from public, anon;
end;
$$;

revoke all on function app_internal.rei_pdv_exigir_login() from public, anon, authenticated, service_role;

