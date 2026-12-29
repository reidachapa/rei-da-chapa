begin;
set local lock_timeout='5s';
select pg_advisory_xact_lock(hashtextextended('rei:checkout:gate',0));
update app_internal.rei_checkout_controle set ativo=false where unico;
commit;
