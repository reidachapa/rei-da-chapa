begin;
create function app_internal.rei_numero_br(t text) returns text
language sql immutable strict set search_path='' as $$
  select case when length(n) in (10,11) then '55'||n else n end
  from (select regexp_replace(t,'[^0-9]','','g') n) a
$$;

create table app_internal.rei_checkout_vinculos(
 pedido uuid primary key references app_internal.rei_checkout_contatos(pedido),
 cliente text not null, codigo text not null, gerente uuid not null,
 criado boolean not null, conferido_em timestamptz not null default clock_timestamp()
);
alter table app_internal.rei_checkout_vinculos enable row level security;
revoke all on function app_internal.rei_numero_br(text) from public,anon,authenticated,service_role;
revoke all on app_internal.rei_checkout_vinculos from public,anon,authenticated,service_role;

-- Executado sob o bloqueio da linha de estado, junto da validação de posse.
create function app_internal.rei_checkout_validar_vinculo() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  v jsonb; c jsonb; ficha jsonb; achados jsonb; antes jsonb; depois jsonb;
  criar boolean; codigo text; sessao jsonb; pos bigint;
begin
  antes:=coalesce(old.dados#>'{porLoja,l1,clientes}','[]');
  depois:=coalesce(new.dados#>'{porLoja,l1,clientes}','[]');
  for v,pos in select x,i from jsonb_array_elements(new.dados#>'{porLoja,l1,pedidos}') with ordinality a(x,i)
    where x->>'id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and not coalesce(old.dados#>'{porLoja,l1,pedidos}' @> jsonb_build_array(jsonb_build_object('id',x->'id')),false)
  loop
    select declarado into c from app_internal.rei_checkout_contatos where pedido=(v->>'id')::uuid;
    if not found then continue; end if;
    sessao:=app_internal.rei_pdv_sessao();
    if not coalesce(sessao @> '{"verificado":true,"perfil":"gerente"}',false)
      or nullif(v->>'catalogoPosse','') is null or not (v ? 'catalogoReferencia') or not coalesce(v @> '{"conferencia":{"conferi":true,"compartilhado":false}}',false)
      or app_internal.rei_numero_br(v#>>'{conferencia,remetente}') is distinct from c->>'telefone'
      or v->>'tipo' is distinct from (select entrega_cotada->>'modalidade' from app_internal.rei_catalogo_pedidos where id=(v->>'id')::uuid)
    then raise exception 'CONFERIR_REMETENTE' using errcode='23514'; end if;
    select coalesce(jsonb_agg(x),'[]') into achados from jsonb_array_elements(antes) x
      where app_internal.rei_numero_br(x->>'telefone')=c->>'telefone';
    criar:=jsonb_array_length(achados)=0;
    select x into ficha from jsonb_array_elements(depois) x where x->>'id'=v->>'clienteId';
    codigo:=ficha->>'numero';
    if nullif(ficha->>'id','') is null or nullif(codigo,'') is null
       or ficha->>'nome' is distinct from v->>'cliente'
       or ficha->>'numero' is distinct from v->>'clienteNumero'
       or app_internal.rei_numero_br(ficha->>'telefone') is distinct from c->>'telefone'
       or (select count(*) from jsonb_array_elements(depois) x where x->>'id'=ficha->>'id'
         or app_internal.rei_numero_br(x->>'telefone')=c->>'telefone' or x->>'numero'=codigo)<>1
       or (criar and (v#>>'{conferencia,acao}' is distinct from 'criar' or ficha->>'nome' is distinct from c->>'nome'
         or ficha->>'codigoCliente' is distinct from codigo or codigo !~ '^[1-9][0-9]*$'
         or depois is distinct from antes||jsonb_build_array(ficha)
         or coalesce(ficha->'enderecos','[]')<>'[]'::jsonb))
       or (not criar and (achados is distinct from jsonb_build_array(ficha) or antes is distinct from depois
         or ficha @> '{"compartilhado":true}' or not (v @> '{"conferencia":{"acao":"vincular","mesmaPessoa":true}}')
         or v#>>'{conferencia,clienteId}' is distinct from ficha->>'id'))
    then raise exception 'REVISAR_FICHA' using errcode='23514'; end if;
    insert into app_internal.rei_checkout_vinculos(pedido,cliente,codigo,gerente,criado)
      values((v->>'id')::uuid,ficha->>'id',codigo,auth.uid(),criar);
    new.dados:=new.dados #- array['porLoja','l1','pedidos',(pos-1)::text,'conferencia'];
  end loop;
  return new;
end $$;
revoke all on function app_internal.rei_checkout_validar_vinculo() from public,anon,authenticated;
create trigger rei_checkout_conferencia before update of dados on public.estado
 for each row when (new.id='atual' and old.dados#>'{porLoja,l1,pedidos}' is distinct from new.dados#>'{porLoja,l1,pedidos}')
 execute function app_internal.rei_checkout_validar_vinculo();
update app_internal.rei_checkout_controle set ativo=true where unico;
commit;
