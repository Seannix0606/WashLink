-- SSO-1: sign in with Google. A Google sign-up is always a customer with no phone and must finish its details once through
-- finish_account_setup, which follows the email sign-up's role rules. Existing accounts are unaffected, the app cannot write
-- the new protected columns, a pre-registered unconfirmed profile is reset when its owner signs in with Google, and a fresh
-- Google sign-in can delete the account. Local Docker stack only; synthetic fixtures.
begin;
create extension if not exists pgtap with schema extensions;
select plan(32);

create temporary table ids (k text primary key, id uuid) on commit drop;
grant select on ids to public;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from ids where k = p $$;
create function pg_temp.profile(p_key text) returns text language sql stable security definer as $$
  select concat_ws('|', p.role, coalesce(p.full_name, ''), coalesce(p.phone_number, ''), coalesce(p.avatar_url, '-'), (p.sign_up_completed_at is not null)::text)
  from public.profiles p where p.id = pg_temp.id(p_key) $$;

-- What Supabase Auth writes for a Google sign-up: no password, provider google, Google's claims as user metadata. The
-- metadata also asks for super_admin, which no provider can grant.
create function pg_temp.google_user(p_key text, p_meta jsonb) returns void language plpgsql as $$
declare
  made uuid := gen_random_uuid();
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  values (made, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', p_key || '@gmail.test', null, now(),
          '{"provider": "google", "providers": ["google"]}', p_meta || '{"role": "super_admin", "email_verified": true}', now(), now());
  insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values ('g-' || p_key, made, p_meta || jsonb_build_object('sub', 'g-' || p_key, 'email', p_key || '@gmail.test'), 'google', now(), now(), now());
  insert into ids values (p_key, made);
end;
$$;

insert into ids values ('email', test_helpers.create_customer('sso-email@local.test'));
select pg_temp.google_user('gina', '{"full_name": "Gina Google", "name": "Gina Google", "avatar_url": "https://lh3.googleusercontent.com/a/gina=s96-c"}');
select pg_temp.google_user('pic', '{"name": "Pia Picture", "picture": "https://lh3.googleusercontent.com/a/pia"}');
select pg_temp.google_user('evil', '{"full_name": "Eve Elsewhere", "avatar_url": "https://evil.example/track.png"}');
select pg_temp.google_user('wanda', '{"full_name": "Wanda Washer"}');
select pg_temp.google_user('olly', '{"full_name": "Olly Owner"}');
update public.platform_settings set washer_signup_open = false;

-- ---------- profiles made at sign-up ----------
select is(pg_temp.profile('email'), 'customer|Local Test Customer||-|true', 'email_sign_up_counts_as_completed');
select is(pg_temp.profile('gina'), 'customer|Gina Google||https://lh3.googleusercontent.com/a/gina=s96-c|false', 'google_sign_up_is_customer_named_with_picture_and_not_completed');
select is(pg_temp.profile('pic'), 'customer|Pia Picture||https://lh3.googleusercontent.com/a/pia|false', 'google_name_and_picture_fallbacks');
select is(pg_temp.profile('evil'), 'customer|Eve Elsewhere||-|false', 'picture_from_another_host_is_dropped');
select ok((select count(*) = 0 from public.profiles p join ids on ids.id = p.id where p.role::text <> 'customer'), 'no_sign_up_gets_super_admin_from_metadata');

-- ---------- the app cannot write the protected columns ----------
select test_helpers.act_as(pg_temp.id('gina'));
select throws_ok($$ update public.profiles set sign_up_completed_at = now() where id = auth.uid() $$, '42501', null, 'app_cannot_mark_itself_completed');
select throws_ok($$ update public.profiles set avatar_url = 'https://evil.example/x.png' where id = auth.uid() $$, '42501', null, 'app_cannot_set_avatar');
select throws_ok($$ update public.profiles set role = 'worker' where id = auth.uid() $$, '42501', null, 'app_cannot_set_role');
select lives_ok($$ update public.profiles set full_name = 'Gina G.' where id = auth.uid() $$, 'app_can_still_edit_its_name');

-- ---------- finishing the account ----------
select throws_ok($$ select public.finish_account_setup('customer', 'Gina Google', '12') $$, '22023',
                 'Enter a phone number washers can call, for example 0917 123 4567.', 'setup_needs_a_real_phone');
select throws_ok($$ select public.finish_account_setup('customer', 'G', '0917 123 4567') $$, '22023', 'Enter your full name.', 'setup_needs_a_name');
select throws_ok($$ select public.finish_account_setup('super_admin', 'Gina Google', '0917 123 4567') $$, '22023', 'Choose a valid account type.', 'setup_refuses_super_admin');
select throws_ok($$ select public.finish_account_setup('worker', 'Gina Google', '0917 123 4567') $$, '22023',
                 'Washer sign-up is closed right now. Choose another account type.', 'setup_refuses_washer_while_sign_up_closed');
select lives_ok($$ select public.finish_account_setup('customer', ' Gina Google ', '0917 123 4567') $$, 'setup_as_customer');
select is(pg_temp.profile('gina'), 'customer|Gina Google|0917 123 4567|https://lh3.googleusercontent.com/a/gina=s96-c|true', 'setup_saves_name_and_phone_and_completes');
select is(coalesce(current_setting('washlink.account_setup', true), ''), '', 'setup_clears_its_flag');
select throws_ok($$ select public.finish_account_setup('owner', 'Gina Google', '0917 123 4567') $$, '22023', 'Your account is already set up.', 'setup_runs_once');
select throws_ok($$ update public.profiles set role = 'owner' where id = auth.uid() $$, '42501', null, 'role_still_locked_after_setup');

select test_helpers.act_as(pg_temp.id('email'));
select throws_ok($$ select public.finish_account_setup('worker', 'Local Test Customer', '0917 123 4567') $$, '22023', 'Your account is already set up.', 'email_account_cannot_use_setup');

select test_helpers.act_as(pg_temp.id('olly'));
select lives_ok($$ select public.finish_account_setup('owner', 'Olly Owner', '0917 000 1111') $$, 'setup_as_owner_like_email_sign_up');
select is(pg_temp.profile('olly'), 'owner|Olly Owner|0917 000 1111|-|true', 'owner_saved');

select test_helpers.act_as_service();
update public.platform_settings set washer_signup_open = true;
select test_helpers.act_as(pg_temp.id('wanda'));
select lives_ok($$ select public.finish_account_setup('worker', 'Wanda Washer', '+63 917 222 3333') $$, 'setup_as_washer_while_sign_up_open');
select is(pg_temp.profile('wanda'), 'worker|Wanda Washer|+63 917 222 3333|-|true', 'washer_saved');
select test_helpers.act_as_service();
update public.platform_settings set washer_signup_open = false;

select ok(not has_function_privilege('anon', 'public.finish_account_setup(text, text, text)', 'execute'), 'signed_out_cannot_run_setup');

-- ---------- a stranger pre-registered the owner's email and never confirmed it ----------
insert into ids values ('pre', test_helpers.create_owner('sso-pre@gmail.test'));
update auth.users set email_confirmed_at = null where id = pg_temp.id('pre');
update public.profiles set phone_number = '0999 999 9999' where id = pg_temp.id('pre');
insert into ids values ('plain', test_helpers.create_owner('sso-plain@local.test'));
update auth.users set email_confirmed_at = null where id = pg_temp.id('plain');
-- What Supabase Auth does when the owner signs in with Google: adds the Google identity, clears the password and the
-- stranger's metadata, and confirms the email.
insert into auth.identities (provider_id, user_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
values ('g-pre', pg_temp.id('pre'), '{"sub": "g-pre", "full_name": "Real Owner", "email": "sso-pre@gmail.test"}', 'google', now(), now(), now());
update auth.users set encrypted_password = null, raw_user_meta_data = '{"full_name": "Real Owner", "avatar_url": "https://lh3.googleusercontent.com/a/real"}'
where id = pg_temp.id('pre');
update auth.users set email_confirmed_at = now() where id = pg_temp.id('pre');
select is(pg_temp.profile('pre'), 'customer|Real Owner||https://lh3.googleusercontent.com/a/real|false', 'pre_registered_profile_is_reset_for_the_real_owner');
select is(coalesce(current_setting('washlink.account_setup', true), ''), '', 'reset_clears_its_flag');
-- A normal email confirmation keeps its password and its profile.
update auth.users set email_confirmed_at = now() where id = pg_temp.id('plain');
select is(pg_temp.profile('plain'), 'owner|Local Test Owner||-|true', 'normal_email_confirmation_changes_nothing');
-- A brand-new Google account confirmed after it was created stays as it was.
update auth.users set email_confirmed_at = null where id = pg_temp.id('pic');
update auth.users set email_confirmed_at = now() where id = pg_temp.id('pic');
select is(pg_temp.profile('pic'), 'customer|Pia Picture||https://lh3.googleusercontent.com/a/pia|false', 'new_google_account_confirmation_changes_nothing');

-- ---------- account deletion after a fresh Google sign-in ----------
select test_helpers.act_as_with_amr(pg_temp.id('evil'), 600, 'oauth');
select throws_ok('select public.delete_my_account()', '42501', 'Enter your password again to delete this account.', 'old_google_sign_in_cannot_delete');
select test_helpers.act_as_with_amr(pg_temp.id('evil'), 0, 'otp');
select throws_ok('select public.delete_my_account()', '42501', 'Enter your password again to delete this account.', 'recovery_session_still_cannot_delete');
select test_helpers.act_as_with_amr(pg_temp.id('evil'), 0, 'oauth');
select lives_ok('select public.delete_my_account()', 'fresh_google_sign_in_can_delete');
select test_helpers.act_as_service();
select ok(not exists (select 1 from auth.users where id = pg_temp.id('evil')), 'google_account_deleted');

select * from finish();
rollback;
