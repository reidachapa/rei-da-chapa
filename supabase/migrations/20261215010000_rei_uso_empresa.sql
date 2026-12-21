-- O cliente antigo grava apenas dados e atualizado_em. Preserve o livro de usos
-- fora desse JSON mesmo durante restaurações e sincronizações antigas.
alter table public.estado add column rei_usos_empresa jsonb not null default '[]';

create function app_internal.rei_proteger_usos() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if current_user in ('authenticated','anon') and
     new.rei_usos_empresa is distinct from old.rei_usos_empresa then
    raise exception 'Use a operação de uso da empresa';
  end if;
  return new;
end $$;
create trigger rei_proteger_usos before update of rei_usos_empresa on public.estado
for each row execute function app_internal.rei_proteger_usos();

create function app_internal.rei_uso_empresa(
 p_id uuid,p_loja text,p_produto text,p_qtd integer,p_custo numeric
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
 sessao jsonb := app_internal.rei_pdv_sessao();
 linha public.estado%rowtype;
 loja jsonb;
 item jsonb;
 pos bigint;
 reservado numeric;
 saldo numeric;
 custo numeric;
 uso jsonb;
begin
 if not coalesce(sessao @> '{"verificado":true,"perfil":"gerente"}',false) or auth.uid() is null then
   raise exception 'Somente gerente' using errcode='42501';
 end if;
 if p_id is null or coalesce(p_qtd,0)<1 or nullif(p_loja,'') is null or nullif(p_produto,'') is null then
   raise exception 'Operação inválida';
 end if;
 -- A criação de reservas lê a mesma linha FOR SHARE.
 select * into strict linha from public.estado where id='atual' for update;
 select u into uso from jsonb_array_elements(linha.rei_usos_empresa) u where u->>'id'=p_id::text;
 if found then
   if not (uso @> jsonb_build_object('loja',p_loja,'produto',p_produto,'qtd',p_qtd,
        'valorUnit',p_custo,'operador',auth.uid())) then
     raise exception 'Identificador reutilizado';
   end if;
   return uso;
 end if;
 loja := linha.dados #> array['porLoja',p_loja];
 select x,n-1 into strict item,pos from jsonb_array_elements(loja->'produtos') with ordinality t(x,n)
 where x->>'id'=p_produto and coalesce(x->>'tipoCadastro','proprio')='proprio'
 and coalesce(x->>'pao','') in ('','false') and not coalesce((x->>'isIng')::boolean,false);
 saldo := (item->>'estoque')::numeric;
 custo := (item->>'custo')::numeric;
 if custo is null or custo <= 0 or custo >= 'Infinity'::numeric or custo is distinct from p_custo then
   raise exception 'Confira o custo do produto';
 end if;
 select coalesce(sum(greatest(0,value::numeric)),0) into reservado
 from jsonb_each_text(loja->'carrinho') where split_part(key,'|',1)=p_produto;
 if p_loja='l1' then
   reservado := reservado + coalesce((app_internal.rei_catalogo_reservado(
      loja,linha.rei_historico_revisao is not null)->>('prod:'||p_produto))::numeric,0);
 end if;
 if saldo is null or saldo >= 'Infinity'::numeric or saldo-p_qtd < reservado then
   raise exception 'Saldo disponível insuficiente após reservas';
 end if;
 uso := jsonb_build_object('id',p_id,'loja',p_loja,'produto',p_produto,'nome',item->>'nome',
   'operador',auth.uid(),'data',clock_timestamp(),'qtd',p_qtd,'valorUnit',custo,
   'valorTotal',round(custo*p_qtd,2),'antes',saldo,'depois',saldo-p_qtd);
 update public.estado set
   dados=jsonb_set(linha.dados,array['porLoja',p_loja,'produtos',pos::text],
      item || jsonb_build_object('estoque',saldo-p_qtd,'ultimoUsoEmpresa',p_id)),
   atualizado_em=greatest(clock_timestamp(),linha.atualizado_em+interval '1 microsecond'),
   rei_usos_empresa=linha.rei_usos_empresa || jsonb_build_array(uso)
 where id='atual';
 return uso;
end $$;

create function public.rei_uso_empresa(p_id uuid,p_loja text,p_produto text,p_qtd integer,p_custo numeric)
returns jsonb language sql security invoker set search_path='' as $$
 select app_internal.rei_uso_empresa($1,$2,$3,$4,$5)
$$;
revoke all on function public.rei_uso_empresa(uuid,text,text,integer,numeric),
 app_internal.rei_uso_empresa(uuid,text,text,integer,numeric) from public,anon;
grant execute on function public.rei_uso_empresa(uuid,text,text,integer,numeric),
 app_internal.rei_uso_empresa(uuid,text,text,integer,numeric) to authenticated;
