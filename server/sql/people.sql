-- Accounts an administrator manages. Applied once, after supabase/migrations.
-- Each function checks the caller's role itself, like the rest of Resolve.
create function public.get_people() returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
  if not private.is_admin() then raise exception 'Administrators only' using errcode='42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id',u.id,'fullName',u.full_name,'email',u.email,'role',u.role,
      'status',case when a.disabled_at is not null then 'disabled' when a.password_hash is null then 'invited' else 'active' end,
      'lastSeen',(select max(s.last_seen) from auth.sessions s where s.user_id=u.id)) order by lower(u.full_name),u.id)
    from public.users u join auth.users a on a.id=u.id where u.org_id=private.auth_org()),'[]');
end $$;

create function public.invite_person(p_email text, p_full_name text, p_role text, p_digest bytea) returns uuid
language plpgsql security definer set search_path='' as $$
declare person uuid;
begin
  if not private.is_admin() then raise exception 'Administrators only' using errcode='42501'; end if;
  if btrim(coalesce(p_full_name,''))='' then raise exception 'Name required' using errcode='22023'; end if;
  insert into auth.users(email,raw_user_meta_data) values(lower(btrim(p_email)),jsonb_build_object('full_name',btrim(p_full_name))) returning id into person;
  insert into public.users(id,org_id,full_name,email,role)
    select person,private.auth_org(),btrim(p_full_name),a.email,p_role::public.user_role from auth.users a where a.id=person;
  insert into auth.invitations(digest,user_id) values(p_digest,person);
  return person;
end $$;

-- A new link replaces the old one. It also lets someone who forgot a password choose another.
create function public.renew_invitation(p_person uuid, p_digest bytea) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not private.is_admin() or not exists(select from public.users where id=p_person and org_id=private.auth_org()) then
    raise exception 'Person not available' using errcode='42501';
  end if;
  insert into auth.invitations(digest,user_id) values(p_digest,p_person)
    on conflict(user_id) do update set digest=excluded.digest, expires_at=now()+interval '7 days';
end $$;

create function public.update_person(p_person uuid, p_role text, p_disabled boolean) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not private.is_admin() then raise exception 'Administrators only' using errcode='42501'; end if;
  -- One administrator always remains, because nobody can change their own access.
  if p_person=auth.uid() then raise exception 'You cannot change your own access' using errcode='22023'; end if;
  update public.users set role=coalesce(p_role::public.user_role,role) where id=p_person and org_id=private.auth_org();
  if not found then raise exception 'Person not available' using errcode='42501'; end if;
  if p_disabled is not null then
    update auth.users set disabled_at=case when p_disabled then coalesce(disabled_at,now()) end where id=p_person;
  end if;
  if p_disabled or p_role='end_user' then
    update public.tickets set assignee_id=null where assignee_id=p_person and status<>'resolved';
  end if;
  if p_disabled then delete from auth.sessions where user_id=p_person; end if;
end $$;
revoke all on function public.get_people(),public.invite_person(text,text,text,bytea),
  public.renew_invitation(uuid,bytea),public.update_person(uuid,text,boolean) from public,anon;
grant execute on function public.get_people(),public.invite_person(text,text,text,bytea),
  public.renew_invitation(uuid,bytea),public.update_person(uuid,text,boolean) to authenticated;
