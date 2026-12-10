-- Infrastructure RPCs are callable only with service credentials.
create table private.relay_outbox (
  id uuid primary key default gen_random_uuid(),
  ticket_id uuid not null unique references public.tickets on delete cascade,
  event_type text not null default 'ticket.created.v1' check (event_type='ticket.created.v1'),
  payload jsonb not null,
  created_at timestamptz not null default now(),
  state text not null default 'pending' check (state in ('pending','publishing','published','failed')),
  attempts integer not null default 0 check(attempts between 0 and 12),
  next_attempt_at timestamptz not null default now(),
  claim uuid, expires_at timestamptz, last_error text,
  job_id uuid, published_at timestamptz,
  check ((state='publishing')=(claim is not null) and (claim is null)=(expires_at is null)),
  check ((state='published')=(job_id is not null) and (job_id is null)=(published_at is null)),
  check (payload=jsonb_build_object('ticket_id',ticket_id))
);
create index relay_outbox_pending on private.relay_outbox(next_attempt_at,id) where state='pending';
create index relay_outbox_expired on private.relay_outbox(expires_at) where state='publishing';
alter table private.relay_outbox enable row level security;
revoke all on private.relay_outbox from public, anon, authenticated;

create function private.enqueue_ticket_notification() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  insert into private.relay_outbox(ticket_id,payload) values(new.id,jsonb_build_object('ticket_id',new.id));
  return new;
end $$;
revoke all on function private.enqueue_ticket_notification() from public,anon,authenticated;
create trigger relay_ticket_created after insert on public.tickets
for each row execute function private.enqueue_ticket_notification();

create function public.claim_relay_event() returns table(event_id uuid,event_type text,payload jsonb,claim uuid)
language plpgsql security definer set search_path='' as $$
begin
  update private.relay_outbox o set state='failed',claim=null,expires_at=null,last_error='lease_exhausted'
  where o.state='publishing' and o.expires_at<=now() and o.attempts=12;
  return query with candidate as (
    select o.id from private.relay_outbox o where (o.state='pending' and o.next_attempt_at<=now())
      or (o.state='publishing' and o.expires_at<=now() and o.attempts<12)
    order by o.next_attempt_at,o.id limit 1 for update skip locked
  ) update private.relay_outbox o set state='publishing',claim=gen_random_uuid(),expires_at=now()+interval '30 seconds',
      attempts=o.attempts+1 from candidate c where o.id=c.id returning o.id,o.event_type,o.payload,o.claim;
end $$;

create function public.finish_relay_event(p_event uuid,p_claim uuid,p_job uuid,p_failure text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if (p_job is null)=(p_failure is null) or p_failure not in ('transient','permanent') then
    raise exception 'invalid publication result';
  end if;
  update private.relay_outbox set state=case when p_job is not null then 'published'
      when attempts=12 or p_failure='permanent' then 'failed' else 'pending' end,
    claim=null, expires_at=null, job_id=p_job,last_error=p_failure,
    published_at=case when p_job is not null then now() end,
    next_attempt_at=now()+make_interval(secs=>least(900,2^attempts)::integer)
  where id=p_event and state='publishing' and claim=p_claim and expires_at>now();
  return found;
end $$;

alter table public.ticket_messages drop constraint ticket_messages_sender_kind_check,
  add check (sender_kind in ('requester','staff','system'));
create table private.relay_receipts (
  event_id uuid primary key references private.relay_outbox(id) on delete cascade,
  received_at timestamptz not null default now()
);
alter table private.relay_receipts enable row level security;
revoke all on private.relay_receipts from public, anon, authenticated;
create function public.receive_ticket_notification(p_event uuid,p_ticket uuid)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  -- Delivery can precede the publisher's acknowledgement. Authenticate against
  -- the committed event and ticket, independently of publication state.
  if not exists(select from private.relay_outbox where id=p_event and ticket_id=p_ticket) then
    raise exception using errcode='22023',message='unknown event';
  end if;
  insert into private.relay_receipts(event_id) values(p_event) on conflict do nothing;
  if not found then return false; end if;
  insert into public.ticket_messages(ticket_id,sender_name,sender_kind,body)
  values(p_ticket,'Resolve','system','Your support request has reached the IT desk. You can follow updates in this conversation.');
  return true;
end $$;
revoke all on function public.claim_relay_event(), public.finish_relay_event(uuid,uuid,uuid,text),
 public.receive_ticket_notification(uuid,uuid) from public,anon,authenticated;
grant execute on function public.claim_relay_event(), public.finish_relay_event(uuid,uuid,uuid,text),
 public.receive_ticket_notification(uuid,uuid) to service_role;
