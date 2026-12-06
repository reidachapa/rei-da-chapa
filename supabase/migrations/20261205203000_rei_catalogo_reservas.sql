-- A fila guarda o consumo da receita vigente na criação. O PDV continua
-- sendo o único responsável pela baixa física ao gravar a venda.
alter table app_internal.rei_catalogo_pedidos add column reserva jsonb,
  add column tokens_revogados uuid[] not null default '{}',
  add column posse_legada boolean not null default false;
update app_internal.rei_catalogo_pedidos set posse_legada=true where estado='em_atendimento';
alter table app_internal.rei_catalogo_pedidos drop constraint rei_catalogo_pedidos_estado_check;
alter table app_internal.rei_catalogo_pedidos add check
  (estado in ('pendente','em_atendimento','entregue_ao_pdv','descartado'));

create function app_internal.rei_catalogo_consumo(loja jsonb, itens jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  with linhas as (
    select i, p, (i->>'quantidade')::numeric as qtd
    from jsonb_array_elements(itens) i
    left join jsonb_array_elements(loja->'produtos') p on p->>'id' = i->>'produtoId'
  ), uso(chave, qtd) as (
    select case when coalesce(p->>'tipoCadastro','') <> 'refeicao' and coalesce(p->>'pao','') ~ '^[a-zA-Z0-9_-]{1,100}$'
                     and jsonb_typeof(p->'pao') = 'string' then 'pao:' || (p->>'pao')
                else 'prod:' || (i->>'produtoId') end, qtd
    from linhas where coalesce(p->>'tipoCadastro','') <> 'refeicao' or nullif(p->>'rendimentoLote','')::numeric > 0
    union all
    select 'ing:' || r.key, qtd * r.value::numeric from linhas
    cross join lateral jsonb_each_text(case when jsonb_typeof(p->'ingredientes')='object' then p->'ingredientes' else '{}' end) r
    where coalesce(p->>'tipoCadastro','') <> 'refeicao' and r.value ~ '^[0-9]+([.][0-9]+)?$'
    union all
    select 'ing:' || substr(a->>'id',5), qtd from linhas cross join lateral jsonb_array_elements(i->'adicionais') a
  )
  select coalesce(jsonb_object_agg(chave,total),'{}') from
    (select chave,sum(qtd) total from uso where qtd>0 group by chave) s
$$;

-- Na implantação, pedidos antigos só têm a lista de itens e adicionais.
update app_internal.rei_catalogo_pedidos p set reserva =
  app_internal.rei_catalogo_consumo(e.dados #> '{porLoja,l1}',p.itens)
from public.estado e where e.id='atual' and p.estado in ('pendente','em_atendimento');

create function app_internal.rei_catalogo_registrado(p_id uuid, loja jsonb, separado boolean)
returns boolean language sql stable security invoker set search_path = '' as $$
 select coalesce(loja->'pedidos' @> jsonb_build_array(jsonb_build_object('id',p_id::text)),false)
     or coalesce(loja->'historico' @> jsonb_build_array(jsonb_build_object('id',p_id::text)),false)
     or (separado and exists(select from app_internal.rei_vendas_historico h
          where h.loja_id='l1' and h.pedido_id=p_id::text and h.dados is not null))
$$;

create function app_internal.rei_catalogo_reservado(loja jsonb, separado boolean)
returns jsonb language sql stable security invoker set search_path = '' as $$
 select coalesce(jsonb_object_agg(chave,total),'{}') from (
   select r.key chave,sum(r.value::numeric) total
   from app_internal.rei_catalogo_pedidos p cross join lateral jsonb_each_text(p.reserva) r
   where p.estado in ('pendente','em_atendimento') and not app_internal.rei_catalogo_registrado(p.id,loja,separado)
   group by r.key
 ) s
$$;

-- Confere a posse na mesma transação que grava a venda e a baixa física.
-- Isso vale também para o envio recuperado após perda de conexão.
create function app_internal.rei_catalogo_validar_checkout()
returns trigger language plpgsql security definer set search_path = '' as $$
declare venda jsonb; fila app_internal.rei_catalogo_pedidos%rowtype;
begin
  for venda in select n from jsonb_array_elements(new.dados #> '{porLoja,l1,pedidos}') n
    where n ? 'catalogoReferencia' and not coalesce(
      old.dados #> '{porLoja,l1,pedidos}' @> jsonb_build_array(jsonb_build_object('id',n->'id')),false)
  loop
    if venda->>'id' !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then continue; end if;
    select * into fila from app_internal.rei_catalogo_pedidos where id=(venda->>'id')::uuid for update;
    if not found then continue; end if;
    if fila.estado <> 'em_atendimento' or fila.expira_em <= clock_timestamp()
       or (not (fila.posse_legada and not (venda ? 'catalogoPosse')) and
           venda->>'catalogoPosse' is distinct from md5(fila.token::text)) then
      raise exception 'CATALOGO_POSSE_ENCERRADA' using errcode='23514';
    end if;
    update app_internal.rei_catalogo_pedidos set estado='entregue_ao_pdv', expira_em=null where id=fila.id;
  end loop;
  return new;
end;
$$;
revoke all on function app_internal.rei_catalogo_validar_checkout() from public, anon, authenticated;
create trigger rei_catalogo_validar_checkout before update of dados on public.estado
  for each row when (new.id='atual' and old.dados #> '{porLoja,l1,pedidos}' is distinct from new.dados #> '{porLoja,l1,pedidos}')
  execute function app_internal.rei_catalogo_validar_checkout();

alter function public.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_fila_selecao;
alter function public.rei_catalogo_fila_selecao(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  pedido app_internal.rei_catalogo_pedidos%rowtype;
  loja jsonb;
  separado boolean;
  reservado jsonb;
  consumo jsonb;
  resultado jsonb;
  grupo record;
  livres jsonb;
  mudou constant jsonb := '{"status":409,"code":"ESTOQUE_ALTERADO","message":"A quantidade disponível mudou. Confira sua sacola."}';
begin
  if p_acao in ('create','replay') and exists(select from app_internal.rei_catalogo_pedidos
      where id=(p_dados->>'id')::uuid and estado='descartado') then
    return '{"status":409,"code":"PEDIDO_DESCARTADO","message":"Este pedido foi encerrado."}';
  end if;
  if p_acao in ('claim','renew','release','complete','discard','liberarAtendimento') then
    -- A gravação normal do PDV bloqueia estado antes da fila.
    perform 1 from public.estado where id='atual' for share;
    select * into pedido from app_internal.rei_catalogo_pedidos where id=(p_dados->>'id')::uuid for update;
    if pedido.estado='descartado' then
      if p_acao='discard' then return '{"ok":true}'; end if;
      return '{"status":409,"code":"JA_REGISTRADO","message":"Este pedido foi descartado."}';
    end if;
    if p_acao='liberarAtendimento' then
      if pedido.estado is distinct from 'em_atendimento' or
         pedido.expira_em is distinct from (p_dados->>'claimExpiraEm')::timestamptz then
        return '{"status":409,"code":"PEDIDO_EM_ATENDIMENTO","message":"O atendimento mudou. Atualize a fila."}';
      end if;
      update app_internal.rei_catalogo_pedidos set estado='pendente',expira_em=null,token=null,
        tokens_revogados=array_append(tokens_revogados,token),posse_legada=false where id=pedido.id;
      return '{"ok":true}';
    end if;
    if p_acao='discard' then
      select dados #> '{porLoja,l1}', rei_historico_revisao is not null into loja,separado
        from public.estado where id='atual' for share;
      if pedido.id is null or pedido.estado='entregue_ao_pdv' or
         (pedido.estado='em_atendimento' and pedido.expira_em>now()) or
         app_internal.rei_catalogo_registrado(pedido.id,loja,separado) then
        return '{"status":409,"code":"PEDIDO_EM_ATENDIMENTO","message":"Atualize a fila antes de descartar este pedido."}';
      end if;
      update app_internal.rei_catalogo_pedidos set estado='descartado',expira_em=null where id=pedido.id;
      return '{"ok":true}';
    end if;
  end if;
  if p_acao='release' then
    resultado := app_internal.rei_catalogo_fila_selecao('release',p_dados);
    if resultado ? 'ok' and pedido.token is not null then
      update app_internal.rei_catalogo_pedidos set tokens_revogados=array_append(tokens_revogados,token),
        token=null,posse_legada=false where id=pedido.id;
    end if;
    return resultado;
  end if;
  if p_acao in ('claim','renew') then
    if (p_dados->>'claimToken')::uuid = any(pedido.tokens_revogados) or
       (pedido.estado='em_atendimento' and pedido.token=(p_dados->>'claimToken')::uuid and pedido.expira_em<=clock_timestamp()) or
       (p_acao='renew' and pedido.estado is distinct from 'entregue_ao_pdv' and
         (pedido.estado is distinct from 'em_atendimento' or pedido.token is distinct from (p_dados->>'claimToken')::uuid)) then
      return '{"status":409,"code":"PEDIDO_EM_ATENDIMENTO","message":"Este atendimento foi encerrado neste aparelho. Atualize a fila."}';
    end if;
    resultado := app_internal.rei_catalogo_fila_selecao('claim',p_dados);
    if resultado ? 'claimToken' then
      update app_internal.rei_catalogo_pedidos set expira_em=clock_timestamp()+interval '60 minutes',
        tokens_revogados=case when pedido.token is not null and pedido.token<>token then array_append(tokens_revogados,pedido.token) else tokens_revogados end,
        posse_legada=p_acao='claim' and cardinality(tokens_revogados)=0 and
          (pedido.token is null or (posse_legada and pedido.token=token))
        where id=pedido.id returning * into pedido;
      return app_internal.rei_catalogo_recibo(pedido,true) || jsonb_build_object('provaPosse',md5(pedido.token::text));
    end if;
    return resultado;
  end if;
  if p_acao not in ('snapshot','create') then
    return app_internal.rei_catalogo_fila_selecao(p_acao,p_dados);
  end if;

  -- Todas as criações serializam na mesma linha, inclusive IDs diferentes.
  -- Preserva a ordem de locks seleção → estado usada pelo catálogo.
  if p_acao='create' then
    perform 1 from app_internal.rei_catalogo_selecao where unico for update;
    resultado := app_internal.rei_catalogo_fila_selecao('replay',p_dados);
    if resultado is not null then return resultado; end if;
  else
    perform 1 from app_internal.rei_catalogo_selecao where unico for share;
  end if;
  select dados #> '{porLoja,l1}', rei_historico_revisao is not null into loja,separado
    from public.estado where id='atual' for share;
  reservado := app_internal.rei_catalogo_reservado(loja,separado);
  if p_acao='snapshot' then
    resultado := app_internal.rei_catalogo_fila_selecao('snapshot',p_dados);
    if resultado is null or resultado ? 'code' or reservado='{}' then return resultado; end if;
  else
    consumo := coalesce(p_dados->'consumo', app_internal.rei_catalogo_consumo(loja,p_dados->'itens'));
  end if;
  for grupo in select * from (values ('produtos','prod:'),('paes','pao:'),('ingredientes','ing:')) g(campo,prefixo) loop
    if p_acao='snapshot' then
      select coalesce(jsonb_agg(case when reservado ? (grupo.prefixo || (item->>'id'))
          then jsonb_set(item,'{estoque}',to_jsonb(greatest(0,coalesce(nullif(item->>'estoque','')::numeric,0)
               - (reservado->>(grupo.prefixo || (item->>'id')))::numeric))) else item end order by pos),'[]')
        into livres from jsonb_array_elements(resultado #> array['dados','porLoja','l1',grupo.campo]) with ordinality a(item,pos);
      resultado := jsonb_set(resultado,array['dados','porLoja','l1',grupo.campo],livres);
    elsif exists (
      select from jsonb_each_text(consumo) n left join jsonb_array_elements(loja->grupo.campo) item
        on n.key=grupo.prefixo || (item->>'id')
      where starts_with(n.key,grupo.prefixo)
        and not (grupo.campo='ingredientes' and coalesce(item->'semEstoque'='true'::jsonb,false))
        and n.value::numeric + coalesce((reservado->>n.key)::numeric,0) >
            coalesce(nullif(item->>'estoque','')::numeric,0) + 0.00000001
    ) then return mudou;
    end if;
  end loop;
  if p_acao='create' then
    resultado := app_internal.rei_catalogo_fila_selecao('create',p_dados);
    if resultado ? 'id' then
      update app_internal.rei_catalogo_pedidos set reserva=consumo where id=(resultado->>'id')::uuid;
    end if;
  end if;
  return resultado;
end;
$$;
revoke all on function public.rei_catalogo_fila(text,jsonb), app_internal.rei_catalogo_consumo(jsonb,jsonb),
  app_internal.rei_catalogo_registrado(uuid,jsonb,boolean), app_internal.rei_catalogo_reservado(jsonb,boolean) from public,anon,authenticated;
grant execute on function public.rei_catalogo_fila(text,jsonb), app_internal.rei_catalogo_consumo(jsonb,jsonb),
  app_internal.rei_catalogo_registrado(uuid,jsonb,boolean), app_internal.rei_catalogo_reservado(jsonb,boolean) to service_role;
