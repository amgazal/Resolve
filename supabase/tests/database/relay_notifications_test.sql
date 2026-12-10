begin;
create extension if not exists pgtap with schema extensions;
select plan(11);
select ok(not has_table_privilege('authenticated','private.relay_outbox','INSERT'), 'clients cannot forge events');
select ok(not has_table_privilege('authenticated','private.relay_outbox','UPDATE'), 'clients cannot acknowledge events');
select ok(not has_table_privilege('anon','private.relay_receipts','INSERT'), 'anonymous clients cannot forge receipts');
select ok(not has_function_privilege('authenticated','relay_infra.claim_relay_event()','EXECUTE'), 'claim is infrastructure only');
select ok(not has_function_privilege('authenticated','relay_infra.finish_relay_event(uuid,uuid,uuid,text)','EXECUTE'), 'finish is infrastructure only');
select ok(not has_function_privilege('anon','relay_infra.receive_ticket_notification(uuid,uuid)','EXECUTE'), 'no anonymous receipt');
select ok(not has_function_privilege('authenticated','relay_infra.receive_ticket_notification(uuid,uuid)','EXECUTE'), 'browser cannot write notifications');
select ok(has_function_privilege('resolve_relay_publisher','relay_infra.claim_relay_event()','EXECUTE'), 'publisher can claim');
select ok(not has_function_privilege('resolve_relay_receiver','relay_infra.finish_relay_event(uuid,uuid,uuid,text)','execute'), 'receiver cannot acknowledge publication');
select ok(not has_function_privilege('resolve_relay_publisher','relay_infra.receive_ticket_notification(uuid,uuid)','execute'), 'publisher cannot deliver');
select ok(not exists (select from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  cross join (values ('resolve_relay_publisher'),('resolve_relay_receiver')) r(role_name)
  where p.prosecdef and n.nspname in ('public','private','auth') and
  has_schema_privilege(r.role_name::name,n.oid,'usage') and has_function_privilege(r.role_name::name,p.oid,'execute')),
  'infrastructure cannot invoke unrelated business or auth security-definer routines');
select * from finish();
rollback;
