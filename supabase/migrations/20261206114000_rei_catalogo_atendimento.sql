-- Calcula na hora da loja. O intervalo inclui a abertura e exclui o encerramento.
create function app_internal.rei_catalogo_turno(semana text[], instante timestamptz)
returns jsonb language sql stable set search_path='' as $$
  with dias as (
    select (instante at time zone 'America/Sao_Paulo')::date + deslocamento as dia
    from generate_series(-1,7) deslocamento
  ), turnos as (
    select dia, semana[extract(isodow from dia)::integer] turno from dias
  ), janelas as (
    select (dia + left(turno,5)::time) at time zone 'America/Sao_Paulo' abre,
           (dia + (right(turno,5) < left(turno,5))::int + right(turno,5)::time)
             at time zone 'America/Sao_Paulo' fecha
    from turnos where turno <> 'fechado'
  )
  select case when count(*) filter(where abre <= instante and instante < fecha) > 0 then
    jsonb_build_object('estado','aberto','mudancaEm',max(fecha) filter(where abre <= instante and instante < fecha))
  else jsonb_build_object('estado','fechado','mudancaEm',min(abre) filter(where abre > instante)) end from janelas;
$$;

-- Este ponto da fila é chamado depois do filtro de idempotência e do bloqueio
-- transacional da seleção. A fila existente continua controlando reservas e baixas.
alter function app_internal.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_fila_antes_atendimento;
create function app_internal.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  ativo boolean;
  semana text[];
  atendimento jsonb;
  resultado jsonb;
begin
  if p_acao not in ('snapshot','create') then
    return app_internal.rei_catalogo_fila_antes_atendimento(p_acao,p_dados);
  end if;
  select c.ativo into ativo from app_internal.rei_catalogo_configuracao c where unico for share;
  if ativo then
    select coalesce(a.horarios_semanais, array(select case when (a.dias & (1 << (dia % 7))) <> 0
      then a.inicio || '-' || a.fim else 'fechado' end from generate_series(1,7) dia order by dia))
      into semana from public.rei_catalogo_aviso a where unico for share;
    atendimento := app_internal.rei_catalogo_turno(semana,clock_timestamp());
  else
    atendimento := '{"estado":"pausado"}';
  end if;
  if p_acao='create' then
    if atendimento->>'estado'='pausado' then
      return '{"code":"CATALOGO_PAUSADO","message":"Pedidos temporariamente pausados. Volte mais tarde.","status":409}';
    elsif atendimento->>'estado'='fechado' then
      return '{"code":"FORA_DO_HORARIO","message":"A loja está fora do horário de atendimento.","status":409}';
    end if;
    return app_internal.rei_catalogo_fila_antes_atendimento(p_acao,p_dados);
  end if;
  if ativo then
    resultado := app_internal.rei_catalogo_fila_antes_atendimento(p_acao,p_dados);
  else
    -- Mesma projeção permitida para o cardápio; as camadas externas filtram a
    -- seleção do gerente, descontam reservas e projetam os campos públicos.
    select jsonb_build_object('versao', e.atualizado_em,'dados',jsonb_build_object(
      'categoriasPDVOcultas',e.dados->'categoriasPDVOcultas','porLoja',jsonb_build_object('l1',
      jsonb_build_object('produtos',coalesce(e.dados#>'{porLoja,l1,produtos}','[]'::jsonb),'paes',coalesce(e.dados#>'{porLoja,l1,paes}','[]'::jsonb),
        'ingredientes',coalesce(e.dados#>'{porLoja,l1,ingredientes}','[]'::jsonb))))) into resultado from public.estado e where id='atual';
  end if;
  return resultado || jsonb_build_object('atendimento',atendimento);
end;
$$;
grant select,update(revisao) on public.rei_catalogo_aviso to service_role;
revoke all on function app_internal.rei_catalogo_fila(text,jsonb),app_internal.rei_catalogo_turno(text[],timestamptz) from public,anon,authenticated;
grant execute on function app_internal.rei_catalogo_fila(text,jsonb),app_internal.rei_catalogo_turno(text[],timestamptz) to service_role;
