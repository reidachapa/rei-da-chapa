-- A seleção consulta os saldos inclusive quando o link público está pausado.
create function app_internal.rei_catalogo_disponiveis_gestao(loja jsonb, reservado jsonb)
returns table(id text, quantidade numeric)
language sql stable security invoker set search_path = '' as $$
  with estoques as (
    select grupo.prefixo || (item->>'id') chave,
      case when grupo.prefixo = 'ing:' and item->'semEstoque' = 'true'::jsonb then null
           else greatest(0,coalesce(nullif(item->>'estoque','')::numeric,0)
                            - coalesce((reservado->>(grupo.prefixo || (item->>'id')))::numeric,0)) end saldo
    from (values ('produtos','prod:'),('paes','pao:'),('ingredientes','ing:')) grupo(campo,prefixo)
    cross join lateral jsonb_array_elements(loja->grupo.campo) item
  )
  select p.item->>'id', min(floor((case when e.chave is null then 0 else e.saldo end + 0.00000001)/c.value::numeric))
  from app_internal.rei_catalogo_produtos_selecionaveis(loja->'produtos') p(item)
  left join lateral jsonb_each_text(app_internal.rei_catalogo_consumo(
    jsonb_build_object('produtos',jsonb_build_array(p.item)),
    jsonb_build_array(jsonb_build_object('produtoId',p.item->>'id','quantidade',1,'adicionais','[]'::jsonb))
  )) c on true
  left join estoques e on e.chave=c.key
  group by p.item->>'id';
$$;

alter function public.rei_catalogo_fila(text,jsonb) rename to rei_catalogo_fila_reservas;
alter function public.rei_catalogo_fila_reservas(text,jsonb) set schema app_internal;
create function public.rei_catalogo_fila(p_acao text,p_dados jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  lista app_internal.rei_catalogo_selecao%rowtype;
  loja jsonb;
  separado boolean;
  saldos jsonb;
  resposta jsonb;
begin
  if p_acao not in ('gestaoSnapshot','setSelection') then
    return app_internal.rei_catalogo_fila_reservas(p_acao,p_dados);
  end if;
  if p_acao='setSelection' then
    select * into strict lista from app_internal.rei_catalogo_selecao where unico for update;
  else
    select * into strict lista from app_internal.rei_catalogo_selecao where unico for share;
  end if;
  select dados #> '{porLoja,l1}', rei_historico_revisao is not null into loja,separado
    from public.estado where id='atual' for share;
  select coalesce(jsonb_object_agg(id,quantidade),'{}') into saldos
    from app_internal.rei_catalogo_disponiveis_gestao(loja,app_internal.rei_catalogo_reservado(loja,separado));
  if p_acao='setSelection' and p_dados->>'revisao'=lista.revisao::text and jsonb_typeof(p_dados->'ids')='array' then
    if exists(select from jsonb_array_elements_text(p_dados->'ids') novo(id)
      where not novo.id=any(lista.ids) and saldos->novo.id='0'::jsonb) then
      return '{"status":409,"code":"ESTOQUE_ALTERADO","message":"A quantidade disponível mudou. Recarregue a seleção."}';
    end if;
  end if;
  resposta := app_internal.rei_catalogo_fila_reservas(p_acao,p_dados);
  if p_acao='gestaoSnapshot' then
    return resposta || jsonb_build_object('produtos',coalesce((select jsonb_agg(
      item || jsonb_build_object('quantidadeDisponivel',saldos->(item->>'id')) order by pos)
      from jsonb_array_elements(resposta->'produtos') with ordinality a(item,pos)),'[]'::jsonb));
  end if;
  return resposta;
end;
$$;
revoke all on function public.rei_catalogo_fila(text,jsonb),app_internal.rei_catalogo_disponiveis_gestao(jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.rei_catalogo_fila(text,jsonb),app_internal.rei_catalogo_disponiveis_gestao(jsonb,jsonb) to service_role;
