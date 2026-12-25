-- The pieces of a hosted platform that Resolve's migrations expect, for running
-- on plain PostgreSQL. Applied once, before supabase/migrations.
do $$
begin
  if not exists (select from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname='service_role') then create role service_role nologin; end if;
  execute format('grant authenticated to %I', current_user);
end $$;
grant usage on schema public to anon, authenticated, service_role;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(btrim(email)) and email ~ '^[^[:space:]@]+@[^[:space:]@]+$' and length(email) <= 320),
  password_hash text,             -- null until an invitation is accepted
  raw_user_meta_data jsonb not null default '{}',
  disabled_at timestamptz,
  created_at timestamptz not null default now(),
  unique (email)
);
-- Only a digest is kept, so a copy of the database cannot sign anyone in.
create table auth.sessions (
  digest bytea primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  last_seen timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days'
);
create index sessions_by_user on auth.sessions(user_id);
create table auth.invitations (
  digest bytea primary key,
  user_id uuid not null unique references auth.users(id) on delete cascade,
  expires_at timestamptz not null default now() + interval '7 days'
);
create table auth.failures (
  subject text not null,
  at timestamptz not null default now()
);
create index failures_by_subject on auth.failures(subject, at);

create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
create function auth.role() returns text language sql stable as
  $$ select current_setting('request.jwt.claims', true)::jsonb->>'role' $$;
revoke all on all tables in schema auth from public;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid(), auth.role() to anon, authenticated, service_role;

create schema storage;
create table storage.buckets (
  id text primary key, name text not null, public boolean not null default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  bucket_id text not null references storage.buckets(id),
  name text not null,
  metadata jsonb not null default '{}',
  data bytea not null,
  created_at timestamptz not null default now(),
  primary key (bucket_id, name)
);
alter table storage.objects enable row level security;
grant usage on schema storage to authenticated, service_role;
grant select on storage.objects to authenticated;
