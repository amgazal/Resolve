-- Relay calls this some time after a ticket is created. It acts only if nobody
-- has picked the ticket up, and at most once, so a repeated delivery is harmless.
create table private.ticket_follow_ups (
  ticket_id uuid primary key references public.tickets(id) on delete cascade,
  raised_at timestamptz not null default now()
);
alter table private.ticket_follow_ups enable row level security;
revoke all on private.ticket_follow_ups from public, anon, authenticated;

create function relay_infra.follow_up_ticket(p_ticket uuid) returns boolean
language plpgsql security definer set search_path='' as $$
declare t public.tickets; waited interval;
begin
  select * into t from public.tickets where id=p_ticket for update;
  if not found or t.status<>'new' or t.assignee_id is not null then return false; end if;
  insert into private.ticket_follow_ups(ticket_id) values(t.id) on conflict do nothing;
  if not found then return false; end if;
  waited := now()-t.created_at;
  update public.tickets set priority=(case t.priority when 'low' then 'medium' else 'high' end)::public.priority_level
    where id=t.id;
  insert into public.ticket_notes(ticket_id,author_id,body)
  values(t.id,null,format('Nobody has picked this up in %s. Priority raised.',
    case when waited>=interval '1 hour' then round(extract(epoch from waited)/3600)||' h' else greatest(1,round(extract(epoch from waited)/60))||' min' end));
  return true;
end $$;
revoke all on function relay_infra.follow_up_ticket(uuid) from public,anon,authenticated,service_role;
grant execute on function relay_infra.follow_up_ticket(uuid) to resolve_relay_receiver;

-- Deleting a question also deletes its answers. By then the question is gone, so
-- the draft lock could not find its tree and refused every such delete. The
-- question's own lock has already checked the draft in this transaction.
create or replace function private.lock_draft() returns trigger
language plpgsql security definer set search_path = public, pg_temp as $$
declare tree_id uuid; t diagnostic_trees; source jsonb;
begin
  if auth.role() is distinct from 'authenticated' then
    if tg_op = 'DELETE' then return old; else return new; end if;
  end if;
  if tg_op = 'DELETE' then source := to_jsonb(old); else source := to_jsonb(new); end if;
  if tg_table_name = 'diagnostic_nodes' then tree_id := (source->>'tree_id')::uuid;
  else
    select n.tree_id into tree_id from diagnostic_nodes n where n.id = (source->>'node_id')::uuid;
    if not found and tg_op = 'DELETE' and pg_trigger_depth() > 1 then return old; end if;
  end if;
  select * into t from diagnostic_trees where id = tree_id for update;
  if not private.is_admin() or t.status is distinct from 'draft' or not exists (
    select 1 from diagnostic_categories where id = t.category_id and org_id = private.auth_org()) then
    raise exception 'Only organization drafts can be edited' using errcode = '42501';
  end if;
  if tg_op = 'DELETE' then return old; else return new; end if;
end $$;
