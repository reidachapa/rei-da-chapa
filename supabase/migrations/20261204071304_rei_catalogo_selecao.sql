-- O cardápio só lista produtos explicitamente selecionados pela gerência.
create table app_internal.rei_catalogo_selecao (
  unico boolean primary key default true check (unico),
  ids text[] not null default '{}',
  revisao uuid not null default gen_random_uuid()
);
insert into app_internal.rei_catalogo_selecao default values;

alter table app_internal.rei_catalogo_selecao enable row level security;
revoke all on table app_internal.rei_catalogo_selecao from public, anon, authenticated;
grant select, update on app_internal.rei_catalogo_selecao to service_role;

create function app_internal.rei_catalogo_produtos_selecionaveis(p_produtos jsonb)
returns setof jsonb
language sql stable security invoker set search_path = ''
as $$
  select distinct on (produto.item ->> 'id') produto.item
  from jsonb_array_elements(case when jsonb_typeof(p_produtos) = 'array' then p_produtos else '[]'::jsonb end)
       with ordinality as produto(item, ordem)
  where jsonb_typeof(produto.item -> 'id') = 'string'
    and produto.item ->> 'id' ~ '^[a-zA-Z0-9_-]{1,100}$'
    and not starts_with(produto.item ->> 'id', 'ing_')
    and jsonb_typeof(produto.item -> 'nome') = 'string'
    and nullif(btrim(produto.item ->> 'nome'), '') is not null
    and coalesce(produto.item ->> 'isIng', 'false') <> 'true'
    and coalesce(produto.item ->> 'ativo', 'true') <> 'false'
    and coalesce(produto.item ->> 'catalogoAtivo', 'true') <> 'false'
    and btrim(regexp_replace(translate(
      lower(coalesce(produto.item ->> 'categoria', '')),
      'ãáàâäéèêëíìîïóòôõöúùûüç', 'aaaaaeeeeiiiiooooouuuuc'
    ), '[^a-z0-9]+', ' ', 'g')) not in (
      'patrimonio', 'patrimonios', 'ingrediente', 'ingredientes', 'insumo', 'insumos', 'adicional', 'adicionais'
    )
  order by produto.item ->> 'id', produto.ordem;
$$;
revoke all on function app_internal.rei_catalogo_produtos_selecionaveis(jsonb) from public, anon, authenticated;
grant execute on function app_internal.rei_catalogo_produtos_selecionaveis(jsonb) to service_role;

-- A função já implantada continua responsável pela pausa, fila, preços e idempotência.
alter function public.rei_catalogo_fila(text, jsonb) set schema app_internal;
revoke all on function app_internal.rei_catalogo_fila(text, jsonb) from public, anon, authenticated;

create function public.rei_catalogo_fila(p_acao text, p_dados jsonb)
returns jsonb
language plpgsql security invoker set search_path = ''
as $$
declare
  v_lista app_internal.rei_catalogo_selecao%rowtype;
  v_itens jsonb;
  v_ids text[];
  v_resultado jsonb;
  v_produtos jsonb;
  v_qtd integer;
  v_invalida constant jsonb := jsonb_build_object(
    'code', 'SELECAO_INVALIDA', 'message', 'A seleção contém itens inválidos. Atualize a lista de produtos.', 'status', 400
  );
  v_desatualizada constant jsonb := jsonb_build_object(
    'code', 'CATALOGO_DESATUALIZADO', 'message', 'O catálogo mudou. Confira o carrinho.', 'status', 409
  );
begin
  if p_acao is null or p_acao not in ('setSelection', 'selection', 'gestaoSnapshot', 'snapshot', 'create') then
    return app_internal.rei_catalogo_fila(p_acao, p_dados);
  end if;

  if p_acao = 'setSelection' then
    v_itens := p_dados -> 'ids';
    if jsonb_typeof(v_itens) is distinct from 'array' then return v_invalida; end if;
    if jsonb_array_length(v_itens) > 1000 or exists (
      select from jsonb_array_elements(v_itens) id(valor)
      where jsonb_typeof(id.valor) <> 'string' or id.valor #>> '{}' !~ '^[a-zA-Z0-9_-]{1,100}$'
    ) then return v_invalida; end if;
    select coalesce(array_agg(id.valor order by id.valor collate "C"), '{}'::text[]), count(distinct id.valor)
    into v_ids, v_qtd
    from jsonb_array_elements_text(v_itens) id(valor);
    if v_qtd <> cardinality(v_ids) then return v_invalida; end if;

    select * into strict v_lista from app_internal.rei_catalogo_selecao where unico for update;
    if v_lista.revisao::text is distinct from p_dados ->> 'revisao' then
      return jsonb_build_object(
        'code', 'SELECAO_DESATUALIZADA', 'message', 'A seleção mudou em outro aparelho. Atualize a lista antes de salvar.', 'status', 409
      );
    end if;
    select dados #> '{porLoja,l1,produtos}' into v_produtos from public.estado where id = 'atual' for share;
    if exists (
      select escolhido.id from unnest(v_ids) escolhido(id)
      except
      select produto.item ->> 'id' from app_internal.rei_catalogo_produtos_selecionaveis(v_produtos) produto(item)
    ) then return v_invalida; end if;

    if v_lista.ids is distinct from v_ids then
      update app_internal.rei_catalogo_selecao set ids = v_ids, revisao = gen_random_uuid()
      where unico returning * into v_lista;
    end if;
    return jsonb_build_object('ids', v_lista.ids, 'revisao', v_lista.revisao);
  end if;

  -- A alteração da seleção e a criação de pedido se serializam nesta linha.
  select * into strict v_lista from app_internal.rei_catalogo_selecao where unico for share;
  if p_acao = 'selection' then
    return jsonb_build_object('ids', v_lista.ids, 'revisao', v_lista.revisao);
  end if;
  if p_acao = 'gestaoSnapshot' then
    select dados #> '{porLoja,l1,produtos}' into v_produtos from public.estado where id = 'atual';
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', item ->> 'id',
      'nome', btrim(item ->> 'nome'),
      'categoria', coalesce(nullif(btrim(item ->> 'categoria'), ''), 'Sem categoria')
    ) order by item ->> 'nome', item ->> 'id'), '[]'::jsonb) into v_produtos
    from app_internal.rei_catalogo_produtos_selecionaveis(v_produtos) produto(item);
    return jsonb_build_object('ids', v_lista.ids, 'revisao', v_lista.revisao, 'produtos', v_produtos);
  end if;
  if p_acao = 'snapshot' then
    v_resultado := app_internal.rei_catalogo_fila(p_acao, p_dados);
    if v_resultado is null or v_resultado ? 'code' then return v_resultado; end if;
    select coalesce(jsonb_agg(item order by item ->> 'id'), '[]'::jsonb) into v_produtos
    from app_internal.rei_catalogo_produtos_selecionaveis(v_resultado #> '{dados,porLoja,l1,produtos}') produto(item)
    where item ->> 'id' = any(v_lista.ids);
    return jsonb_set(v_resultado, '{dados,porLoja,l1,produtos}', v_produtos) ||
      jsonb_build_object('ids', v_lista.ids, 'revisao', v_lista.revisao);
  end if;

  -- Retentativas válidas de pedidos confirmados retornam o recibo original.
  v_resultado := app_internal.rei_catalogo_fila('replay', p_dados);
  if v_resultado is not null then return v_resultado; end if;
  if v_lista.revisao::text is distinct from p_dados ->> 'revisao' then return v_desatualizada; end if;
  v_itens := p_dados -> 'itens';
  if jsonb_typeof(v_itens) is distinct from 'array' or exists (
    select from jsonb_array_elements(case when jsonb_typeof(v_itens) = 'array' then v_itens else '[]'::jsonb end) produto(item)
    where not coalesce(produto.item ->> 'produtoId' = any(v_lista.ids), false)
  ) then return v_desatualizada; end if;
  return app_internal.rei_catalogo_fila(p_acao, p_dados);
end;
$$;
revoke all on function public.rei_catalogo_fila(text, jsonb) from public, anon, authenticated;
grant execute on function public.rei_catalogo_fila(text, jsonb) to service_role;
