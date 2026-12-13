create table app_internal.rei_tarifas_entrega (
  unico boolean primary key default true check (unico),
  revisao uuid not null default gen_random_uuid(),
  faixas jsonb not null default '[]',
  configurada boolean not null default false
);
insert into app_internal.rei_tarifas_entrega default values;
alter table app_internal.rei_tarifas_entrega enable row level security;
revoke all on app_internal.rei_tarifas_entrega from public,anon,authenticated;
grant select,update on app_internal.rei_tarifas_entrega to service_role;

alter table app_internal.rei_catalogo_pedidos add column entrega_cotada jsonb;
alter function app_internal.rei_catalogo_recibo(app_internal.rei_catalogo_pedidos,boolean)
  rename to rei_catalogo_recibo_sem_tarifa;
create function app_internal.rei_catalogo_recibo(p_pedido app_internal.rei_catalogo_pedidos,p_incluir_token boolean)
returns jsonb language sql stable security invoker set search_path='' as $$
  select app_internal.rei_catalogo_recibo_sem_tarifa(p_pedido,p_incluir_token) || coalesce(p_pedido.entrega_cotada,'{}');
$$;

create function app_internal.rei_tarifa_minuto(faixas jsonb, minuto integer)
returns integer language sql immutable security invoker set search_path='' as $$
  select (f->>'centavos')::integer from jsonb_array_elements(faixas) f
  where mod(minuto-(f->>'inicio')::integer+1440,1440) <
        mod((f->>'fim')::integer-(f->>'inicio')::integer+1440,1440) limit 1;
$$;

alter function public.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_fila_sem_tarifa;
alter function public.rei_catalogo_fila_sem_tarifa(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  cfg app_internal.rei_tarifas_entrega%rowtype;
  faixas jsonb := p_dados->'faixas';
  f jsonb;
  momento timestamptz;
  local_hora time;
  valor integer;
  resultado jsonb;
  cotacao jsonb;
  modalidade text := p_dados->>'modalidade';
  erro_faixas constant jsonb := '{"code":"FAIXAS_INVALIDAS","status":400,"message":"Confira as faixas, os valores e os horários sobrepostos."}';
  erro_tarifa constant jsonb := '{"code":"TARIFA_ALTERADA","status":409,"message":"A tarifa de entrega mudou. Confira as opções antes de confirmar."}';
begin
  if p_acao not in ('deliverySettings','setDeliverySettings','deliveryQuote','create') then
    return app_internal.rei_catalogo_fila_sem_tarifa(p_acao,p_dados);
  end if;
  if p_acao='setDeliverySettings' then
    select * into strict cfg from app_internal.rei_tarifas_entrega where unico for update;
    if cfg.revisao::text is distinct from p_dados->>'revisao' then
      return '{"code":"TARIFAS_DESATUALIZADAS","status":409,"message":"As tarifas mudaram em outro aparelho. Recarregue antes de editar."}';
    end if;
    if jsonb_typeof(faixas) is distinct from 'array' then return erro_faixas; end if;
    if jsonb_array_length(faixas)>48 then return erro_faixas; end if;
    for f in select value from jsonb_array_elements(faixas) loop
      if jsonb_typeof(f->'inicio') is distinct from 'number' or jsonb_typeof(f->'fim') is distinct from 'number'
        or jsonb_typeof(f->'centavos') is distinct from 'number'
        or f->>'inicio' !~ '^[0-9]{1,4}$' or f->>'fim' !~ '^[0-9]{1,4}$'
        or f->>'centavos' !~ '^[0-9]{1,7}$' then return erro_faixas; end if;
      if (f->>'inicio')::int>=1440 or (f->>'fim')::int>=1440 or f->>'inicio'=f->>'fim' then return erro_faixas; end if;
    end loop;
    -- Cada início deve pertencer apenas à sua própria faixa, inclusive na virada do dia.
    if exists (select from jsonb_array_elements(faixas) a where
      (select count(*) from jsonb_array_elements(faixas) b
       where mod((a->>'inicio')::int-(b->>'inicio')::int+1440,1440) <
             mod((b->>'fim')::int-(b->>'inicio')::int+1440,1440))>1) then return erro_faixas; end if;
    update app_internal.rei_tarifas_entrega set configurada=true,faixas=p_dados->'faixas',revisao=gen_random_uuid()
      where unico returning * into cfg;
  else
    if p_acao='create' then
      perform 1 from app_internal.rei_catalogo_selecao where unico for update;
      resultado := app_internal.rei_catalogo_fila_sem_tarifa('replay',p_dados);
      if resultado is not null then return resultado; end if;
    end if;
    select * into strict cfg from app_internal.rei_tarifas_entrega where unico for share;
  end if;
  if p_acao in ('deliverySettings','setDeliverySettings') then
    return jsonb_build_object('faixas',cfg.faixas,'configurada',cfg.configurada,'revisao',cfg.revisao);
  end if;
  if p_acao='create' then
    resultado := app_internal.rei_catalogo_fila_sem_tarifa(p_acao,p_dados);
    if not coalesce(resultado ? 'id',false) then return resultado; end if;
  end if;
  momento := clock_timestamp();
  local_hora := (momento at time zone 'America/Sao_Paulo')::time;
  valor := app_internal.rei_tarifa_minuto(cfg.faixas,extract(hour from local_hora)::int*60+extract(minute from local_hora)::int);
  if p_acao='deliveryQuote' then
    return jsonb_build_object('configurada',cfg.configurada,'taxaEntrega',valor,'horarioServidor',momento);
  end if;
  -- Clientes anteriores não escolheram uma modalidade. Só são aceitos antes da configuração.
  if modalidade is null and not cfg.configurada and not p_dados ? 'modalidade' then return resultado; end if;
  if modalidade='retirada' then valor:=0; end if;
  if modalidade is null or modalidade not in ('retirada','entrega') or valor is null
     or to_jsonb(valor) is distinct from p_dados->'taxaEntregaEsperada' then
    -- A exceção reverte criação, reserva e contadores antes da resposta de conflito.
    raise exception using errcode='P0409',message='TARIFA_ALTERADA';
  end if;
  cotacao := jsonb_build_object('modalidade',modalidade,'taxaEntrega',valor,'subtotalItens',(resultado->>'total')::int,
    'totalComEntrega',(resultado->>'total')::bigint+valor,'horarioTarifa',momento);
  update app_internal.rei_catalogo_pedidos set entrega_cotada=cotacao where id=(resultado->>'id')::uuid;
  return resultado || cotacao;
exception when sqlstate 'P0409' then return erro_tarifa;
end;
$$;
revoke all on function app_internal.rei_catalogo_recibo(app_internal.rei_catalogo_pedidos,boolean),
  app_internal.rei_tarifa_minuto(jsonb,integer),public.rei_catalogo_fila(text,jsonb) from public,anon,authenticated;
grant execute on function app_internal.rei_catalogo_recibo(app_internal.rei_catalogo_pedidos,boolean),
  app_internal.rei_tarifa_minuto(jsonb,integer),public.rei_catalogo_fila(text,jsonb) to service_role;
