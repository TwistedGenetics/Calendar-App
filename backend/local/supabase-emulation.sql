-- LOCAL TEST HARNESS ONLY. Never apply to a hosted project.
--
-- Emulates the pieces of Supabase the migrations depend on, so the RLS policies
-- can be tested on a throwaway local PostgreSQL cluster:
--   * roles `anon` and `authenticated` (what PostgREST switches to per request)
--   * login role `authenticator` that can only SET ROLE to those two
--   * `auth.users` and `auth.uid()`, which reads the verified JWT subject from the
--     transaction setting `request.jwt.claim.sub` (PostgREST sets it from the JWT;
--     the harness sets it directly to act as Jamie, Sam or the outsider).
-- On Supabase these already exist and this file is not used.

create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role authenticator login noinherit;
grant anon to authenticator;
grant authenticated to authenticator;

create schema auth;
grant usage on schema auth to anon, authenticated;

create table auth.users (
  id uuid primary key,
  email text unique
);

create function auth.uid() returns uuid
language sql stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

grant execute on function auth.uid() to anon, authenticated;
