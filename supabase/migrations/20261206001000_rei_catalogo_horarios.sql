-- Segunda a domingo. NULL preserva a interpretação dos campos históricos.
alter table public.rei_catalogo_aviso add column horarios_semanais text[];
create function public.rei_catalogo_semana_valida(semana text[])
returns boolean language sql immutable strict set search_path = '' as $$
  select array_ndims(semana) = 1 and array_lower(semana, 1) = 1 and cardinality(semana) = 7
    and not exists (
      select from unnest(semana) turno where turno is null or (
        turno <> 'fechado' and (
          turno !~ '^([01][0-9]|2[0-3]):[0-5][0-9]-([01][0-9]|2[0-3]):[0-5][0-9]$'
          or left(turno, 5) = right(turno, 5)
        )
      )
    );
$$;
alter table public.rei_catalogo_aviso add constraint rei_catalogo_horarios_validos
  check (public.rei_catalogo_semana_valida(horarios_semanais));
grant update (horarios_semanais) on public.rei_catalogo_aviso to authenticated;
