-- =============================================================
-- WashLink SSO-1 - sign in with Google (Supabase Auth's own Google provider). No new auth system and no new user table:
-- a Google sign-in creates the usual auth.users row and the usual profiles row (through the existing on_auth_user_created
-- trigger and the existing role whitelist). This migration only adds what a social sign-in needs on top:
-- 1) profiles.sign_up_completed_at and profiles.avatar_url. An account made through Google starts as a customer with no
--    phone number and must finish its details (phone, name, account type) once, through finish_account_setup. Every
--    existing profile and every email sign-up counts as completed. Both columns are protected like role: the app cannot
--    write them directly.
-- 2) The provider never chooses the role: a Google sign-up is always created as a customer. Choosing washer or shop owner
--    afterwards follows the same rules as the email sign-up (washer only while washer sign-up is open).
-- 3) Pre-registered email: if someone signed up with another person's email and never confirmed it, and the real owner later
--    signs in with Google, Supabase Auth links Google to that row, clears its password and drops its other identities. The
--    profile the stranger filled in would remain, so it is reset here and the owner sets up the account themselves.
-- 4) Account deletion accepts a fresh Google sign-in as well as a fresh password sign-in, so Google-only accounts can delete
--    themselves. A recovery or magic-link session (otp) is still refused.
-- Existing email and password accounts are not changed. Additive: no committed migration changes.
-- =============================================================

alter table public.profiles add column if not exists sign_up_completed_at timestamptz;
alter table public.profiles add column if not exists avatar_url text;

-- Everyone who already has an account went through the full sign-up form.
update public.profiles set sign_up_completed_at = coalesce(created_at, now()) where sign_up_completed_at is null;

-- The two new columns join id, role and created_at as columns only a trusted session (or account setup below) may change.
create or replace function public.profile_protected_column_changes(
  p_old jsonb,
  p_new jsonb
)
returns text[]
language sql
immutable
set search_path = public, pg_temp
as $$
  select coalesce(array_agg(entry.key order by entry.key), '{}')
  from jsonb_each(p_new) entry
  where (entry.key in ('id', 'role', 'created_at', 'sign_up_completed_at', 'avatar_url')
         or entry.key like '%verif%'
         or entry.key like '%admin%')
    and entry.value is distinct from (p_old -> entry.key);
$$;
revoke all on function public.profile_protected_column_changes(jsonb, jsonb) from public, anon, authenticated;

-- Same guard as 2026_10_24_w2a, plus one narrow exception: finish_account_setup and the unconfirmed-account reset set the
-- transaction-local flag washlink.account_setup to the id of the one profile they are changing. No client can set it:
-- PostgREST only sets request.* settings, and no client-callable function sets this one.
create or replace function public.guard_profile_protected_columns()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  changed_keys text[];
  restored jsonb;
begin
  if public.is_trusted_db_session() then
    return new;
  end if;
  if coalesce(current_setting('washlink.account_setup', true), '') = old.id::text then
    return new;
  end if;
  changed_keys := public.profile_protected_column_changes(to_jsonb(old), to_jsonb(new));
  if cardinality(changed_keys) = 0 then
    return new;
  end if;
  if session_user::text = 'supabase_auth_admin' then
    -- GoTrue metadata sync (S5): never break auth, silently keep the old values.
    select jsonb_object_agg(k, to_jsonb(old) -> k) into restored from unnest(changed_keys) k;
    new := jsonb_populate_record(new, restored);
    return new;
  end if;
  raise exception 'Your role and verification fields cannot be changed from the app.'
    using errcode = '42501';
end;
$$;
revoke all on function public.guard_profile_protected_columns() from public, anon, authenticated;

-- Only a picture served by Google is kept, so a profile can never point the app at another host.
create or replace function public.google_avatar_url(p_meta jsonb)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case when url ~ '^https://[a-z0-9-]+\.googleusercontent\.com/[^\s"''<>]*$' and length(url) <= 1000 then url end
  from (select coalesce(nullif(p_meta ->> 'avatar_url', ''), p_meta ->> 'picture') as url) u
$$;
revoke all on function public.google_avatar_url(jsonb) from public, anon, authenticated;

-- 1) and 2): fills the new columns when a profile is created. Runs before the role whitelist (trigger names sort that way).
create or replace function public.apply_sign_in_provider_to_profile()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  provider text;
  meta jsonb;
begin
  select u.raw_app_meta_data ->> 'provider', coalesce(u.raw_user_meta_data, '{}'::jsonb) into provider, meta
  from auth.users u where u.id = new.id;
  if provider is null or provider in ('email', 'phone') then
    new.sign_up_completed_at := coalesce(new.sign_up_completed_at, now());
    return new;
  end if;
  -- A social sign-in: the provider never picks the role, and the person adds their phone number (and, if they want, another
  -- account type) in the app before using it.
  new.role := 'customer';
  new.sign_up_completed_at := null;
  new.phone_number := '';
  new.full_name := left(btrim(coalesce(nullif(btrim(new.full_name), ''), meta ->> 'full_name', meta ->> 'name', '')), 120);
  new.avatar_url := public.google_avatar_url(meta);
  return new;
end;
$$;
revoke all on function public.apply_sign_in_provider_to_profile() from public, anon, authenticated;

drop trigger if exists profiles_apply_sign_in_provider on public.profiles;
create trigger profiles_apply_sign_in_provider
  before insert on public.profiles
  for each row execute function public.apply_sign_in_provider_to_profile();

-- Finishing a Google sign-up, once. The account type follows the email sign-up's rules (sanitize_profile_role_on_insert):
-- customer, shop owner, or washer only while washer sign-up is open. super_admin is never possible.
create or replace function public.finish_account_setup(p_role text, p_full_name text, p_phone_number text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  me uuid := auth.uid();
  current_profile public.profiles;
  wanted text := lower(btrim(coalesce(nullif(btrim(p_role), ''), 'customer')));
  wanted_name text := btrim(coalesce(p_full_name, ''));
  wanted_phone text := btrim(coalesce(p_phone_number, ''));
begin
  if me is null then
    raise exception 'Sign in to finish setting up your account.' using errcode = '42501';
  end if;
  select * into current_profile from public.profiles p where p.id = me for update;
  if current_profile.id is null then
    raise exception 'Your account could not be found. Sign out and sign in again.' using errcode = '22023';
  end if;
  if current_profile.sign_up_completed_at is not null then
    raise exception 'Your account is already set up.' using errcode = '22023';
  end if;
  if char_length(wanted_name) not between 2 and 120 then
    raise exception 'Enter your full name.' using errcode = '22023';
  end if;
  if wanted_phone !~ '^[0-9+() -]{7,20}$' or char_length(regexp_replace(wanted_phone, '[^0-9]', '', 'g')) < 7 then
    raise exception 'Enter a phone number washers can call, for example 0917 123 4567.' using errcode = '22023';
  end if;
  if wanted not in ('customer', 'owner', 'worker') then
    raise exception 'Choose a valid account type.' using errcode = '22023';
  end if;
  if wanted = 'worker' and not coalesce((select s.washer_signup_open from public.platform_settings s where s.id), false) then
    raise exception 'Washer sign-up is closed right now. Choose another account type.' using errcode = '22023';
  end if;
  if wanted <> current_profile.role::text and current_profile.role::text <> 'customer' then
    raise exception 'Your account type cannot be changed.' using errcode = '22023';
  end if;
  perform set_config('washlink.account_setup', me::text, true);
  update public.profiles p
  set role = wanted, full_name = wanted_name, phone_number = wanted_phone, sign_up_completed_at = now()
  where p.id = me;
  perform set_config('washlink.account_setup', '', true);
end;
$$;
revoke all on function public.finish_account_setup(text, text, text) from public, anon, service_role;
grant execute on function public.finish_account_setup(text, text, text) to authenticated;

-- 3) A stranger pre-registered this email and never confirmed it; the owner just signed in with Google and Supabase Auth
-- confirmed the email, cleared the password and dropped the other identities. Reset the profile the stranger filled in.
-- A normal email confirmation keeps a password, and a brand-new Google profile is not completed yet, so neither is touched.
create or replace function public.reset_profile_after_social_takeover_of_unconfirmed_account()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if old.email_confirmed_at is null and new.email_confirmed_at is not null
     and coalesce(new.encrypted_password, '') = ''
     and exists (select 1 from auth.identities i where i.user_id = new.id and i.provider not in ('email', 'phone')) then
    perform set_config('washlink.account_setup', new.id::text, true);
    update public.profiles p
    set role = 'customer',
        full_name = left(btrim(coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', '')), 120),
        phone_number = '',
        avatar_url = public.google_avatar_url(coalesce(new.raw_user_meta_data, '{}'::jsonb)),
        sign_up_completed_at = null
    where p.id = new.id and p.sign_up_completed_at is not null;
    perform set_config('washlink.account_setup', '', true);
  end if;
  return null;
end;
$$;
revoke all on function public.reset_profile_after_social_takeover_of_unconfirmed_account() from public, anon, authenticated;

drop trigger if exists on_auth_user_social_takeover_of_unconfirmed on auth.users;
create trigger on_auth_user_social_takeover_of_unconfirmed
  after update of email_confirmed_at on auth.users
  for each row execute function public.reset_profile_after_social_takeover_of_unconfirmed_account();

-- 4) Same as 2026_11_06_b2ck, except a fresh Google sign-in (amr method oauth) also counts. The name is kept because
-- delete_my_account calls it.
create or replace function public.auth_recent_password_sign_in(p_max_age_seconds integer default 300)
returns boolean
language sql
stable
set search_path = public, pg_temp
as $$
  select exists (
    select 1 from jsonb_array_elements(
      case when jsonb_typeof(auth.jwt() -> 'amr') = 'array' then auth.jwt() -> 'amr' else '[]'::jsonb end) e
    where e ->> 'method' in ('password', 'oauth')
      and case when jsonb_typeof(e -> 'timestamp') = 'number' then (e ->> 'timestamp')::numeric end
          between extract(epoch from now()) - p_max_age_seconds and extract(epoch from now()) + 60)
$$;
revoke all on function public.auth_recent_password_sign_in(integer) from public, anon, authenticated, service_role;

-- Rollback (manual):
-- drop trigger if exists on_auth_user_social_takeover_of_unconfirmed on auth.users;
-- drop function if exists public.reset_profile_after_social_takeover_of_unconfirmed_account();
-- drop function if exists public.finish_account_setup(text, text, text);
-- drop trigger if exists profiles_apply_sign_in_provider on public.profiles;
-- drop function if exists public.apply_sign_in_provider_to_profile();
-- drop function if exists public.google_avatar_url(jsonb);
-- then re-run the 2026_10_24_w2a definitions of profile_protected_column_changes and guard_profile_protected_columns and the
-- 2026_11_06_b2ck definition of auth_recent_password_sign_in, and drop profiles.avatar_url and profiles.sign_up_completed_at.
