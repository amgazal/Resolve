-- What IT did to fix a ticket, in words the requester can read. The next
-- technician to get the same diagnosis sees it too.
alter table public.tickets add column resolution text
  check (resolution is null or (btrim(resolution) <> '' and char_length(resolution) <= 1000));
create index tickets_past_fixes_idx on public.tickets (org_id, diagnosis_id, resolved_at desc) where resolution is not null;
create index diagnostic_sessions_recent_idx on public.diagnostic_sessions (org_id, created_at) where diagnosis_id is not null;

-- Resolves a ticket, or adds the fix to one already resolved.
create function public.resolve_ticket(p_ticket_id uuid, p_resolution text default null) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  t tickets;
  v_fix text := nullif(btrim(coalesce(p_resolution, '')), '');
begin
  if not private.is_staff() then raise exception 'Only the IT desk can update tickets' using errcode = '42501'; end if;
  if char_length(v_fix) > 1000 then raise exception 'Keep the fix under 1,000 characters' using errcode = '22023'; end if;
  select * into t from tickets where id = p_ticket_id and org_id = private.auth_org() for update;
  if not found then raise exception 'Ticket not found' using errcode = 'no_data_found'; end if;
  update tickets set status = 'resolved', resolution = coalesce(v_fix, resolution) where id = t.id;
end $$;

-- For the technician: this ticket's fix, and the last few that worked for the same diagnosis.
create function public.get_ticket_fixes(p_ticket_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t tickets;
begin
  if not private.is_staff() then raise exception 'The IT desk is for technicians' using errcode = '42501'; end if;
  select * into t from tickets where id = p_ticket_id and org_id = private.auth_org();
  if not found then raise exception 'Ticket not found' using errcode = 'no_data_found'; end if;
  return jsonb_build_object('resolution', t.resolution, 'pastFixes', coalesce((
    select jsonb_agg(jsonb_build_object('reference', f.reference, 'fix', f.resolution, 'resolvedAt', f.resolved_at) order by f.resolved_at desc)
    from (select reference, resolution, resolved_at from tickets
           where org_id = t.org_id and diagnosis_id = t.diagnosis_id and id <> t.id and status = 'resolved' and resolution is not null
           order by resolved_at desc limit 3) f), '[]'::jsonb));
end $$;

-- How often people fix each problem themselves, and which steps do it. Counts
-- only: no names, and nothing about who reported what.
create function public.what_works() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not private.is_staff() then raise exception 'The IT desk is for technicians' using errcode = '42501'; end if;
  return (
    with recent as (
      select id, diagnosis_id, status from diagnostic_sessions
       where org_id = private.auth_org() and diagnosis_id is not null and created_at >= now() - interval '90 days'
    ), per_step as (
      select r.diagnosis_id, a.step_id,
             count(*) filter (where a.outcome <> 'skipped') as tried,
             count(*) filter (where a.outcome = 'fixed') as fixed
        from recent r join step_attempts a on a.session_id = r.id
       where r.status in ('resolved', 'escalated') group by 1, 2
    ), per_diagnosis as (
      select d.id, d.short_label, count(*) filter (where r.status = 'resolved') as solved,
             count(*) filter (where r.status = 'escalated') as sent
        from recent r join diagnoses d on d.id = r.diagnosis_id
       where r.status in ('resolved', 'escalated') group by d.id, d.short_label
    )
    select jsonb_build_object(
      'days', 90,
      'solved', (select count(*) from recent where status = 'resolved'),
      'sent', (select count(*) from recent where status = 'escalated'),
      'unknown', (select count(*) from recent where status = 'abandoned'),
      'diagnoses', coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'label', p.short_label, 'solved', p.solved, 'sent', p.sent,
        'steps', (select coalesce(jsonb_agg(jsonb_build_object('title', st.title, 'tried', coalesce(s.tried, 0), 'fixed', coalesce(s.fixed, 0)) order by st.position), '[]'::jsonb)
                    from troubleshooting_steps st left join per_step s on s.step_id = st.id and s.diagnosis_id = p.id
                   where st.diagnosis_id = p.id)) order by p.sent desc, p.solved desc, p.short_label), '[]'::jsonb))
    from per_diagnosis p);
end $$;

create or replace function public.get_my_ticket(p_ticket_id uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare t tickets; result jsonb;
begin
  select * into t from tickets where id = p_ticket_id and requester_id = auth.uid() and org_id = private.auth_org();
  if not found then raise exception 'Request not found' using errcode = '42501'; end if;
  -- Explicit projection: never serialize tickets/notes wholesale.
  result := jsonb_build_object('id', t.id, 'reference', t.reference, 'subject', t.subject,
    'status', t.status, 'createdAt', t.created_at, 'resolution', t.resolution,
    'categoryLabel', coalesce((select label from diagnostic_categories where id = t.category_id), 'General'),
    'description', coalesce((select description from diagnostic_sessions where id = t.session_id), ''),
    'messages', private.public_thread(t.id));
  return result;
end $$;

revoke all on function public.resolve_ticket(uuid, text), public.get_ticket_fixes(uuid), public.what_works() from public, anon;
grant execute on function public.resolve_ticket(uuid, text), public.get_ticket_fixes(uuid), public.what_works() to authenticated;
