begin;
-- Uma venda só pode sair dos totais uma vez. O original permanece no livro privado.
create table app_internal.rei_estornos_combo (
  pedido_id uuid primary key,
  periodo_aberto_confirmado boolean not null check(periodo_aberto_confirmado),
  operador uuid not null,
  instante timestamptz not null default clock_timestamp(),
  venda jsonb not null,
  reposicao jsonb not null,
  total_centavos bigint not null check(total_centavos >= 0)
);
alter table app_internal.rei_estornos_combo enable row level security;
revoke all on app_internal.rei_estornos_combo from public, anon, authenticated, service_role;

create function app_internal.rei_proteger_combo() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if new.loja_id <> 'l1' then return new; end if;
  if new.dados is not null and exists(select from app_internal.rei_estornos_combo
     where pedido_id::text=new.pedido_id) then
    raise exception 'Venda já estornada. Atualize o PDV.';
  end if;
  if tg_op='UPDATE' and old.dados ? 'baixasCombo' then
    if new.dados is null and not exists(select from app_internal.rei_estornos_combo
         where pedido_id::text=old.pedido_id) then
      raise exception 'Use o estorno do combo.';
    end if;
    if new.dados is not null and (new.dados->'baixasCombo' is distinct from old.dados->'baixasCombo'
       or new.dados->'itens' is distinct from old.dados->'itens'
       or new.dados->'total' is distinct from old.dados->'total') then
      raise exception 'Composição e total do combo são históricos.';
    end if;
  end if;
  return new;
end $$;
revoke all on function app_internal.rei_proteger_combo() from public,anon,authenticated,service_role;
create trigger rei_proteger_combo before insert or update of dados on app_internal.rei_vendas_historico
  for each row execute function app_internal.rei_proteger_combo();

create function app_internal.rei_estornar_combo(p_id uuid,p_revisao bigint,p_periodo_aberto boolean default false)
returns jsonb language plpgsql security definer set search_path='' set timezone='America/Sao_Paulo' as $$
declare
  e public.estado%rowtype;
  v jsonb;
  fila app_internal.rei_catalogo_pedidos%rowtype;
  movimentos jsonb;
  grupo text;
  atual jsonb;
  lista jsonb;
  pos integer;
  saldo numeric;
  r record;
  total bigint;
  gravacao jsonb;
begin
  if app_internal.rei_vendas_exigir_equipe() is distinct from 'gerente' then
    raise exception 'Somente gerente pode estornar.' using errcode='42501';
  end if;
  select * into strict e from public.estado where id='atual' for update;
  select total_centavos into total from app_internal.rei_estornos_combo where pedido_id=p_id;
  if found then return jsonb_build_object('repetido',true,'centavos',total); end if;
  if e.rei_historico_revisao is null or p_revisao is distinct from e.rei_historico_revisao then
    raise exception 'Atualize o histórico antes do estorno.';
  end if;
  select dados into strict v from app_internal.rei_vendas_historico
    where loja_id='l1' and pedido_id=p_id::text and dados is not null for update;
  select * into strict fila from app_internal.rei_catalogo_pedidos
    where id=p_id and estado='entregue_ao_pdv' for update;
  if v->>'status' is distinct from 'finalizado' or v->>'catalogoReferencia' is distinct from fila.referencia
     or not exists(select from jsonb_array_elements(fila.itens) i where i ? 'combo')
     or exists(select from jsonb_array_elements(e.dados#>'{porLoja,l1,pedidos}') p where p->>'id'=p_id::text)
     or jsonb_typeof(v->'baixasCombo') is distinct from 'array'
     or jsonb_typeof(v->'total') is distinct from 'number' then
    raise exception 'Venda sem baixa de combo confirmada.';
  end if;
  -- O caixa calcula o mês em São Paulo. Não há livro de ajustes entre meses.
  if p_periodo_aberto is not true then
    raise exception 'Confirme que o período está aberto. Nenhum estorno aplicado.';
  end if;
  if v->>'data' is null or v->>'finalizadoEm' is null or exists(
    select from (
      select unnest(array[v->>'data',v->>'finalizadoEm',v->>'pagoEm']) instante
      union all select evento->>'data' from jsonb_array_elements(v->'log') evento
        where evento->>'status'='pagamento_recebido'
    ) datas where instante is not null and
      date_trunc('month',instante::timestamptz at time zone 'America/Sao_Paulo')
        is distinct from date_trunc('month',clock_timestamp() at time zone 'America/Sao_Paulo')
  ) then
    raise exception 'Estorno bloqueado. Venda ou pagamento de outra competência. O caixa não possui ajuste entre períodos.';
  end if;
  -- Só inverter deltas físicos vinculados à reserva e à mesma contagem.
  if exists(select from jsonb_array_elements(v->'baixasCombo') m
    where coalesce(m->>'tipo','') not in ('produto','pao','ingrediente')
      or m->>'campo' is distinct from 'estoque' or jsonb_typeof(m->'delta') is distinct from 'number'
      or (m->>'delta')::numeric >= 0 or coalesce(m->>'id','')='') then
    raise exception 'Baixa estimada ou inválida. Confira a contagem antes de estornar.';
  end if;
  select jsonb_object_agg(chave,q) into movimentos from (
    select (case m->>'tipo' when 'produto' then 'prod:' when 'pao' then 'pao:' else 'ing:' end)
      ||(m->>'id') chave, sum(-(m->>'delta')::numeric) q
    from jsonb_array_elements(v->'baixasCombo') m group by 1
  ) x;
  if movimentos is null or movimentos is distinct from fila.reserva then
    raise exception 'Baixa diferente da reserva original.';
  end if;
  for r in select * from jsonb_each_text(movimentos) loop
    grupo:=case split_part(r.key,':',1) when 'prod' then 'produtos' when 'pao' then 'paes' else 'ingredientes' end;
    lista:=e.dados#>array['porLoja','l1',grupo];
    select (ord-1)::integer,(p->>'estoque')::numeric,p into strict pos,saldo,atual
      from jsonb_array_elements(lista) with ordinality l(p,ord)
      where p->>'id'=split_part(r.key,':',2) and jsonb_typeof(p->'estoque')='number';
    if grupo='ingredientes' and (atual->>'semEstoque'='true' or exists(
      select from jsonb_array_elements(v->'baixasCombo') m where m->>'tipo'='ingrediente'
        and m->>'id'=atual->>'id' and (not (m ? 'contagemEstoqueId') or
          (m->>'contagemEstoqueId') is distinct from (atual->>'contagemEstoqueId'))
    )) then
      raise exception 'A contagem do ingrediente mudou. Nenhum estorno aplicado.';
    end if;
    e.dados:=jsonb_set(e.dados,array['porLoja','l1',grupo,pos::text,'estoque'],to_jsonb(saldo+r.value::numeric));
  end loop;
  total:=round((v->>'total')::numeric*100);
  insert into app_internal.rei_estornos_combo(pedido_id,operador,periodo_aberto_confirmado,venda,reposicao,total_centavos)
    values(p_id,auth.uid(),p_periodo_aberto,v,movimentos,total);
  -- O caixa é calculado pelo histórico ativo. A marca de remoção já usada pela
  -- sincronização retira a venda uma vez, sem despesa ou pagamento fictício.
  gravacao:=app_internal.rei_estado_salvar_com_vendas(e.atualizado_em,clock_timestamp(),
    e.dados,
    jsonb_build_array(jsonb_build_object('loja_id','l1','pedido_id',p_id::text,'dados',null)));
  if jsonb_array_length(gravacao) is distinct from 1 then raise exception 'Conflito de gravação.'; end if;
  return jsonb_build_object('repetido',false,'centavos',total);
end $$;
create function public.rei_estornar_combo(p_id uuid,p_revisao bigint,p_periodo_aberto boolean default false)
returns jsonb language sql security invoker set search_path='' as $$
  select app_internal.rei_estornar_combo(p_id,p_revisao,p_periodo_aberto);
$$;
revoke all on function app_internal.rei_estornar_combo(uuid,bigint,boolean),public.rei_estornar_combo(uuid,bigint,boolean)
  from public,anon,authenticated,service_role;
grant execute on function app_internal.rei_estornar_combo(uuid,bigint,boolean),public.rei_estornar_combo(uuid,bigint,boolean) to authenticated;
commit;
