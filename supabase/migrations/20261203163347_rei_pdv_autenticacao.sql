-- Fase de preparação: o PDV legado continua até o corte administrativo.
create table app_internal.rei_pdv_configuracao (
  unico boolean primary key default true check (unico),
  exigido boolean not null default false
);
insert into app_internal.rei_pdv_configuracao default values;

create table app_internal.rei_pdv_equipe (
  usuario_id uuid primary key references auth.users(id) on delete cascade,
  perfil text not null check (perfil in ('gerente', 'atendente')),
  ativo boolean not null default true
);

alter table app_internal.rei_pdv_configuracao enable row level security;
alter table app_internal.rei_pdv_equipe enable row level security;
revoke all on table app_internal.rei_pdv_configuracao, app_internal.rei_pdv_equipe
  from public, anon, authenticated, service_role;

create function app_internal.rei_pdv_sessao()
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
      and coalesce(auth.jwt() ->> 'aal' = 'aal2', false)
      and coalesce(
        (auth.jwt() -> 'amr') @> '[{"method":"totp"}]'::jsonb
        or (auth.jwt() -> 'amr') @> '[{"method":"mfa/totp"}]'::jsonb,
        false
      )
      and exists (
        select from auth.mfa_factors f
        where f.user_id = equipe.usuario_id and f.factor_type = 'totp' and f.status = 'verified'
      )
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

create function public.rei_pdv_sessao()
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$ select app_internal.rei_pdv_sessao(); $$;

create function app_internal.rei_pdv_exigir_acesso(p_gerente boolean)
returns void
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- O papel assumido pelo PostgREST persiste mesmo em uma função security definer.
  v_papel text := coalesce(nullif(current_setting('role', true), 'none'), session_user);
  v_sessao jsonb;
begin
  if v_papel not in ('anon', 'authenticated') then return; end if;
  v_sessao := app_internal.rei_pdv_sessao();
  if (v_papel = 'anon' and v_sessao ->> 'exigido' = 'false')
    or (v_papel = 'authenticated' and v_sessao ->> 'verificado' = 'true'
      and (not p_gerente or v_sessao ->> 'perfil' = 'gerente')) then
    return;
  end if;
  raise exception using errcode = '42501', message = 'Acesso ao PDV não autorizado.';
end;
$$;

revoke all on function app_internal.rei_pdv_sessao(), public.rei_pdv_sessao(),
  app_internal.rei_pdv_exigir_acesso(boolean) from public, anon, authenticated;
grant usage on schema app_internal to anon, authenticated;
grant execute on function app_internal.rei_pdv_sessao(), public.rei_pdv_sessao(),
  app_internal.rei_pdv_exigir_acesso(boolean) to anon, authenticated;
grant execute on function app_internal.rei_pdv_exigir_acesso(boolean) to service_role;

revoke truncate, references, trigger on table public.estado, public.fila_impressao, public.fila_impressao_estacoes,
  app_internal.pedido_contadores, app_internal.pedido_reservas_numero from public, anon, authenticated;

-- Restrições independentes das políticas permissivas preexistentes.
-- UPDATE do registro atual permanece necessário ao checkout dos dois perfis.
create policy rei_pdv_sessao_verificada on public.estado as restrictive for all to authenticated
  using (
    (select app_internal.rei_pdv_sessao() ->> 'verificado' = 'true') and
    (id = 'atual' or (select app_internal.rei_pdv_sessao() ->> 'perfil' = 'gerente'))
  )
  with check (
    (select app_internal.rei_pdv_sessao() ->> 'verificado' = 'true') and
    (id = 'atual' or (select app_internal.rei_pdv_sessao() ->> 'perfil' = 'gerente'))
  );
create policy rei_pdv_estado_criar_auxiliar on public.estado as restrictive for insert to authenticated
  with check (starts_with(id, 'backup_') or starts_with(id, 'rascunho_compra_v1:'));
create policy rei_pdv_estado_excluir_auxiliar on public.estado as restrictive for delete to authenticated
  using (starts_with(id, 'backup_') or starts_with(id, 'rascunho_compra_v1:'));

do $$
declare
  alvo regclass;
begin
  foreach alvo in array array[
    'public.estado'::regclass, 'public.fila_impressao'::regclass, 'public.fila_impressao_estacoes'::regclass,
    'app_internal.pedido_contadores'::regclass, 'app_internal.pedido_reservas_numero'::regclass
  ] loop
    execute format($politica$
      create policy rei_pdv_acesso_legado on %s as restrictive for all to anon
      using ((select app_internal.rei_pdv_sessao() ->> 'exigido' = 'false'))
      with check ((select app_internal.rei_pdv_sessao() ->> 'exigido' = 'false'))
    $politica$, alvo);
    if alvo <> 'public.estado'::regclass then
      execute format($politica$
        create policy rei_pdv_sessao_verificada on %s as restrictive for all to authenticated
        using ((select app_internal.rei_pdv_sessao() ->> 'verificado' = 'true'))
        with check ((select app_internal.rei_pdv_sessao() ->> 'verificado' = 'true'))
      $politica$, alvo);
    end if;
  end loop;
end;
$$;

-- Mantém a implementação atual como invoker. Os pontos de entrada verificam MFA
-- antes de tocar os contadores ou a fila, que também têm RLS própria.
alter function public.reservar_numero_pedido(text, text) set schema app_internal;
create function public.reservar_numero_pedido(p_loja_id text, p_request_id text)
returns table (numero_geral bigint, numero_dia bigint, data_comercial date)
language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return query select r.numero_geral, r.numero_dia, r.data_comercial
    from app_internal.reservar_numero_pedido(p_loja_id, p_request_id) r;
end;
$$;

alter function public.fila_impressao_reservar_estacao(text, text, text, integer) set schema app_internal;
create function public.fila_impressao_reservar_estacao(
  p_loja_id text, p_estacao_id text, p_nome_estacao text, p_lease_segundos integer default 60
)
returns table (reservada boolean, id_estacao text, nome_estacao text, lease_ate timestamptz)
language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return query select r.reservada, r.id_estacao, r.nome_estacao, r.lease_ate
    from app_internal.fila_impressao_reservar_estacao(p_loja_id, p_estacao_id, p_nome_estacao, p_lease_segundos) r;
end;
$$;

alter function public.fila_impressao_renovar_estacao(text, text, integer) set schema app_internal;
create function public.fila_impressao_renovar_estacao(
  p_loja_id text, p_estacao_id text, p_lease_segundos integer default 60
)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return app_internal.fila_impressao_renovar_estacao(p_loja_id, p_estacao_id, p_lease_segundos);
end;
$$;

alter function public.fila_impressao_liberar_estacao(text, text) set schema app_internal;
create function public.fila_impressao_liberar_estacao(p_loja_id text, p_estacao_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return app_internal.fila_impressao_liberar_estacao(p_loja_id, p_estacao_id);
end;
$$;

alter function public.fila_impressao_proximo(text, text, integer) set schema app_internal;
create function public.fila_impressao_proximo(
  p_loja_id text, p_estacao_id text, p_lease_segundos integer default 90
)
returns setof public.fila_impressao
language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return query select * from app_internal.fila_impressao_proximo(p_loja_id, p_estacao_id, p_lease_segundos);
end;
$$;

alter function public.fila_impressao_finalizar(uuid, text, text, boolean, text) set schema app_internal;
create function public.fila_impressao_finalizar(
  p_job_id uuid, p_loja_id text, p_estacao_id text, p_impresso boolean, p_erro text default null
)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return app_internal.fila_impressao_finalizar(p_job_id, p_loja_id, p_estacao_id, p_impresso, p_erro);
end;
$$;

alter function public.fila_impressao_reenviar(uuid, text, text) set schema app_internal;
create function public.fila_impressao_reenviar(p_job_id uuid, p_loja_id text, p_estacao_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(false);
  return app_internal.fila_impressao_reenviar(p_job_id, p_loja_id, p_estacao_id);
end;
$$;

revoke all on function public.reservar_numero_pedido(text, text),
  public.fila_impressao_reservar_estacao(text, text, text, integer),
  public.fila_impressao_renovar_estacao(text, text, integer), public.fila_impressao_liberar_estacao(text, text),
  public.fila_impressao_proximo(text, text, integer), public.fila_impressao_finalizar(uuid, text, text, boolean, text),
  public.fila_impressao_reenviar(uuid, text, text) from public;
grant execute on function public.reservar_numero_pedido(text, text),
  public.fila_impressao_reservar_estacao(text, text, text, integer),
  public.fila_impressao_renovar_estacao(text, text, integer), public.fila_impressao_liberar_estacao(text, text),
  public.fila_impressao_proximo(text, text, integer), public.fila_impressao_finalizar(uuid, text, text, boolean, text),
  public.fila_impressao_reenviar(uuid, text, text) to anon, authenticated, service_role;

create or replace function public.rei_tamanho_banco_bytes()
returns bigint language plpgsql stable security invoker set search_path = '' as $$
begin
  perform app_internal.rei_pdv_exigir_acesso(true);
  return pg_catalog.pg_database_size(pg_catalog.current_database());
end;
$$;

create or replace function app_internal.rei_uso_fotos_catalogo()
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  v_resultado jsonb;
begin
  perform app_internal.rei_pdv_exigir_acesso(true);
  select jsonb_build_object('arquivos', count(*), 'bytes', coalesce(sum(case
    when o.metadata ->> 'size' ~ '^[0-9]{1,12}$' then (o.metadata ->> 'size')::bigint else 0 end), 0))
  into v_resultado from storage.objects o where o.bucket_id = 'rei-catalogo-fotos';
  return v_resultado;
end;
$$;

-- Executar somente pelo administrador, depois de confirmar a sessão MFA do gerente no PDV.
create function app_internal.rei_pdv_exigir_login()
returns void language plpgsql security invoker set search_path = '' as $$
begin
  lock table app_internal.rei_pdv_equipe in share row exclusive mode;
  if not exists (
    select
    from app_internal.rei_pdv_equipe e join auth.users u on u.id = e.usuario_id
    join auth.mfa_factors f on f.user_id = e.usuario_id
    where e.ativo and e.perfil = 'gerente'
      and u.email_confirmed_at is not null and u.deleted_at is null and not coalesce(u.is_anonymous, false)
      and (u.banned_until is null or u.banned_until <= now())
      and f.factor_type = 'totp' and f.status = 'verified'
  ) then
    raise exception using errcode = '23514', message = 'Nenhum gerente ativo com e-mail e TOTP confirmados.';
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

create function app_internal.rei_catalogo_exigir_pdv_fechado()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  v_exigido boolean;
begin
  select exigido into v_exigido from app_internal.rei_pdv_configuracao where unico for share;
  if not coalesce(v_exigido, false) then
    raise exception using errcode = '23514', message = 'PDV_ACESSO_ABERTO';
  end if;
  return new;
end;
$$;
revoke all on function app_internal.rei_catalogo_exigir_pdv_fechado() from public, anon, authenticated, service_role;
create trigger rei_catalogo_exigir_pdv_fechado
  before insert or update of ativo on app_internal.rei_catalogo_configuracao
  for each row when (new.ativo) execute function app_internal.rei_catalogo_exigir_pdv_fechado();
