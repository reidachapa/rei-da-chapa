create table public.rei_catalogo_aviso (
  unico boolean primary key default true check (unico),
  ativo boolean not null default true,
  texto text not null default 'Confira nosso horário de atendimento antes de escolher seu pedido.' check (length(trim(texto)) between 1 and 500),
  dias integer not null default 127 check (dias between 1 and 127),
  inicio text not null default '20:00' check (inicio ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  fim text not null default '04:00' check (fim ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' and fim <> inicio),
  revisao uuid not null default gen_random_uuid()
);
alter table public.rei_catalogo_aviso enable row level security;
revoke all on public.rei_catalogo_aviso from public, anon, authenticated;
grant select on public.rei_catalogo_aviso to anon, authenticated;
grant update (ativo, texto, dias, inicio, fim, revisao) on public.rei_catalogo_aviso to authenticated;
create policy leitura on public.rei_catalogo_aviso for select to anon, authenticated using (true);
create policy gerente on public.rei_catalogo_aviso for update to authenticated
  using ((select public.rei_pdv_sessao()) @> '{"perfil":"gerente","verificado":true}')
  with check ((select public.rei_pdv_sessao()) @> '{"perfil":"gerente","verificado":true}');
insert into public.rei_catalogo_aviso default values;
