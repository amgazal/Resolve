-- Operators create separate, rotatable LOGIN roles and grant one group to each.
create role resolve_relay_publisher nologin nosuperuser nobypassrls;
create role resolve_relay_receiver nologin nosuperuser nobypassrls;
create schema relay_infra;
revoke all on schema relay_infra from public, anon, authenticated, service_role;
grant usage on schema relay_infra to resolve_relay_publisher, resolve_relay_receiver;
alter function public.claim_relay_event() set schema relay_infra;
alter function public.finish_relay_event(uuid,uuid,uuid,text) set schema relay_infra;
alter function public.receive_ticket_notification(uuid,uuid) set schema relay_infra;
revoke all on all functions in schema relay_infra from public,anon,authenticated,service_role;
grant execute on function relay_infra.claim_relay_event(),relay_infra.finish_relay_event(uuid,uuid,uuid,text)
 to resolve_relay_publisher;
grant execute on function relay_infra.receive_ticket_notification(uuid,uuid) to resolve_relay_receiver;

create function relay_infra.outbox_status() returns table(pending bigint, oldest_seconds float8,
  published bigint, failed bigint, expired bigint, retry_attempts bigint)
language sql stable security definer set search_path='' as $$
  select count(*) filter(where state='pending'),
    coalesce(extract(epoch from now()-min(created_at) filter(where state<>'published')),0)::float8,
    count(*) filter(where state='published'), count(*) filter(where state='failed'),
    count(*) filter(where state='publishing' and expires_at<=now()),
    coalesce(sum(greatest(attempts-1,0)),0)::bigint from private.relay_outbox;
$$;
revoke all on function relay_infra.outbox_status() from public,anon,authenticated,service_role;
grant execute on function relay_infra.outbox_status() to resolve_relay_publisher;
