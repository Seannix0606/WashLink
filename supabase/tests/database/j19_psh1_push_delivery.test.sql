-- PUSH-1: important booking events reach a locked phone or a closed browser. The registry marks exactly three categories
-- 'push'; each new notification in one of them queues one pg_net call to the sender, with the shared secret from Vault, and
-- nothing is queued without both Vault secrets, for any other category, or for a repeat of the same notification. Browser
-- subscriptions are written only through the two RPCs, only for the caller, only on the browsers' own push services, and only
-- the sender (service_role) reads them. Local Docker stack only; synthetic fixtures; nothing is sent (the queue is rolled back).
begin;
create extension if not exists pgtap with schema extensions;
select plan(52);

create temporary table ids (k text primary key, id uuid) on commit drop;
grant select on ids to public;
create function pg_temp.id(p text) returns uuid language sql stable as $$ select id from ids where k = p $$;

insert into ids values
  ('c1', test_helpers.create_customer('psh-c1@local.test')),
  ('c2', test_helpers.create_customer('psh-c2@local.test')),
  ('op', test_helpers.create_customer('psh-operator@local.test')),
  ('svc', (select id from public.services where key = 'basic_exterior'));
update public.services set price_is_draft = false;
update public.service_addons set price_is_draft = false;
update public.platform_settings set bookings_open = true, max_new_bookings_per_hour = 100, max_open_bookings_per_customer = 50;

-- The only washer: an operator working every day, all day.
select public.make_platform_operator('psh-operator@local.test') is not null as made;
update public.independent_workers set verification_status = 'suspended' where profile_id <> pg_temp.id('op');
update public.independent_workers set base_latitude = 14.5995, base_longitude = 120.9842, service_radius_km = 20
  where profile_id = pg_temp.id('op');
insert into public.independent_worker_services values (pg_temp.id('op'), pg_temp.id('svc'));
insert into public.independent_worker_hours (worker_id, weekday, start_minute, end_minute)
  select pg_temp.id('op'), d, 0, 1440 from generate_series(0, 6) d;

create function pg_temp.at(p_days integer, p_minute integer) returns timestamptz language sql stable as $$
  select ((now() at time zone 'Asia/Manila')::date + p_days + make_interval(mins => p_minute)) at time zone 'Asia/Manila' $$;
create function pg_temp.book(p_key text, p_start timestamptz) returns void language plpgsql as $$
declare
  made uuid;
begin
  perform test_helpers.act_as(pg_temp.id('c1'));
  select r.booking_id into made from public.create_service_booking(pg_temp.id('svc'), 'sedan', 'Toyota', 'Vios', 2020, '{}',
    '12 Sample Street, Makati City', 14.5995, 120.9842, '', '', false, p_start, 'key-psh-' || p_key) r;
  perform test_helpers.act_as_service();
  insert into ids values (p_key, made);
end;
$$;
create function pg_temp.offer(p_key text) returns uuid language sql stable as $$
  select d.id from public.dispatch_requests d where d.booking_id = pg_temp.id(p_key) and d.worker_id = pg_temp.id('op') and d.status = 'offered' $$;
-- The push calls queued in this transaction, to the test URL only.
create function pg_temp.pushes() returns setof jsonb language sql stable as $$
  select jsonb_build_object('queued', q.id, 'headers', q.headers, 'record', convert_from(q.body, 'utf8')::jsonb -> 'record', 'timeout', q.timeout_milliseconds)
  from net.http_request_queue q where q.url = 'https://push.local.test/functions/v1/send-service-push' order by q.id $$;
create function pg_temp.push_count() returns integer language sql stable as $$ select count(*)::int from pg_temp.pushes() $$;
create function pg_temp.push_for(p_category text, p_recipient text) returns jsonb language sql stable as $$
  select p from pg_temp.pushes() p where p -> 'record' ->> 'category' = p_category
    and (p -> 'record' ->> 'recipient_id')::uuid = pg_temp.id(p_recipient) order by (p ->> 'queued')::bigint desc limit 1 $$;
-- A valid-looking browser key and auth secret (base64url, unpadded).
create function pg_temp.p256dh() returns text language sql immutable as $$ select 'B' || repeat('A', 86) $$;
create function pg_temp.auth_secret() returns text language sql immutable as $$ select repeat('Q', 22) $$;
create function pg_temp.fcm(p_n integer) returns text language sql immutable as $$
  select 'https://fcm.googleapis.com/fcm/send/psh-' || p_n || ':APA91b-test' $$;

-- ---------- 1) Registry ----------
select is((select string_agg(category, ',' order by category) from public.notification_categories where external_delivery = 'push'),
          'service_booking.message,service_booking.request,service_booking.update', 'psh_exactly_three_categories_push');
select is((select string_agg(category, ',' order by category) from public.notification_categories
           where category like 'service_booking.%' and external_delivery = 'never'),
          'service_booking.request_closed', 'psh_request_closed_stays_in_app_only');
select is(test_helpers.attempt($$ update public.notification_categories set external_delivery = 'email' where category = 'service_booking.update' $$)
          || ',' || test_helpers.attempt($$ update public.notification_categories set external_delivery = 'sms' where category = 'service_booking.update' $$),
          '23514,23514', 'psh_email_and_sms_still_refused');
select test_helpers.act_as(pg_temp.id('c1'));
select is(test_helpers.attempt($$ update public.notification_categories set external_delivery = 'never' where category = 'service_booking.update' $$),
          '42501', 'psh_client_cannot_turn_push_off_or_on');
select test_helpers.act_as_service();

-- ---------- 2) Without both Vault secrets nothing is queued ----------
select pg_temp.book('quiet', pg_temp.at(3, 600));
select isnt(pg_temp.offer('quiet'), null, 'psh_quiet_booking_offered_to_operator');
select is((select count(*)::int from public.notifications where recipient_id = pg_temp.id('op') and category = 'service_booking.request'),
          1, 'psh_in_app_request_written_without_secrets');
select is(pg_temp.push_count(), 0, 'psh_nothing_queued_without_secrets');
select vault.create_secret('https://push.local.test/functions/v1/send-service-push', 'washlink_push_function_url') is not null as made;
select pg_temp.book('half', pg_temp.at(4, 600));
select is(pg_temp.push_count(), 0, 'psh_nothing_queued_with_url_but_no_secret');
select vault.create_secret('psh-local-test-secret-value', 'washlink_push_webhook_secret') is not null as made;

-- ---------- 3) A job offer reaches the washer, with its expiry ----------
select pg_temp.book('job', pg_temp.at(5, 600));
-- "We are finding a washer" to the customer, then the offer to the washer.
select is((select string_agg((p -> 'record' ->> 'category') || ':' || (case (p -> 'record' ->> 'recipient_id')::uuid when pg_temp.id('op') then 'op'
                                when pg_temp.id('c1') then 'c1' else '?' end), ',' order by (p ->> 'queued')::bigint) from pg_temp.pushes() p),
          'service_booking.update:c1,service_booking.request:op', 'psh_offer_and_search_update_pushed_once_each');
select is(pg_temp.push_for('service_booking.request', 'op') -> 'headers' ->> 'x-webhook-secret', 'psh-local-test-secret-value',
          'psh_push_carries_vault_secret');
select is(pg_temp.push_for('service_booking.request', 'op') -> 'headers' ->> 'Content-Type', 'application/json', 'psh_push_is_json');
select is((pg_temp.push_for('service_booking.request', 'op') -> 'record' ->> 'expires_at')::timestamptz,
          (select expires_at from public.dispatch_requests where id = pg_temp.offer('job')), 'psh_offer_push_carries_offer_expiry');
select is((pg_temp.push_for('service_booking.request', 'op') -> 'record' ->> 'subject_id')::uuid, pg_temp.id('job'), 'psh_offer_push_names_booking');
select is((pg_temp.push_for('service_booking.request', 'op') -> 'record') - array['id', 'recipient_id', 'subject_id', 'created_at', 'expires_at'],
          (select jsonb_build_object('category', n.category, 'title', n.title, 'body', n.body, 'subject_type', n.subject_type)
           from public.notifications n where n.recipient_id = pg_temp.id('op') and n.subject_id = pg_temp.id('job')),
          'psh_push_text_is_the_in_app_text');
select is((pg_temp.push_for('service_booking.request', 'op') -> 'record' ->> 'id')::uuid,
          (select n.id from public.notifications n where n.recipient_id = pg_temp.id('op') and n.subject_id = pg_temp.id('job')),
          'psh_push_names_the_notification_row');
select is((pg_temp.push_for('service_booking.request', 'op') ->> 'timeout')::int, 10000, 'psh_push_waits_up_to_ten_seconds');

-- ---------- 4) Acceptance reaches the customer, a chat message reaches the other person ----------
select test_helpers.act_as(pg_temp.id('op'));
select lives_ok($$ select public.accept_dispatch_request(pg_temp.offer('job')) $$, 'psh_operator_accepts');
select test_helpers.act_as_service();
select is(pg_temp.push_for('service_booking.update', 'c1') -> 'record' ->> 'body', 'A washer accepted your booking.', 'psh_customer_hears_acceptance');
select is((pg_temp.push_for('service_booking.update', 'c1') -> 'record' ->> 'expires_at'), null, 'psh_update_has_no_expiry');
select test_helpers.act_as(pg_temp.id('c1'));
select lives_ok($$ select public.send_service_booking_message(pg_temp.id('job'), 'Gate is open.') $$, 'psh_customer_sends_message');
select test_helpers.act_as_service();
select is(pg_temp.push_for('service_booking.message', 'op') -> 'record' ->> 'title', 'New message', 'psh_washer_hears_message');
select is((select count(*)::int from pg_temp.pushes() p where p -> 'record' ->> 'body' like '%Gate is open%'), 0,
          'psh_message_text_itself_is_never_pushed');
select is((select count(*)::int from pg_temp.pushes() p where (p -> 'record' ->> 'recipient_id')::uuid = pg_temp.id('c2')), 0,
          'psh_no_push_for_someone_not_on_the_booking');
select is(pg_temp.push_count(), (select count(*)::int from public.notifications n where n.created_at = now() and n.category in
            ('service_booking.request', 'service_booking.update', 'service_booking.message') and n.subject_id in (pg_temp.id('job'))),
          'psh_one_push_per_push_category_notification');

-- ---------- 5) No push for other categories or for a repeat ----------
select is(test_helpers.attempt($$ select public.enqueue_notification(pg_temp.id('op'), 'service_booking.request_closed', 'Request closed',
            'Another washer took this booking.', 'service_request:' || gen_random_uuid() || ':closed', 'service_booking', gen_random_uuid()) $$),
          'succeeded', 'psh_closed_request_written');
select is((select count(*)::int from pg_temp.pushes() p where p -> 'record' ->> 'category' = 'service_booking.request_closed'), 0,
          'psh_closed_request_not_pushed');
create temporary table counts (k text primary key, n integer) on commit drop;
insert into counts values ('before', pg_temp.push_count());
create function pg_temp.enqueue_update() returns text language sql as $$
  select test_helpers.attempt($q$ select public.enqueue_notification(pg_temp.id('c1'), 'service_booking.update', 'Booking WL-abcdefgh',
    'Your washer is on the way.', 'service_booking:' || pg_temp.id('job') || ':999', 'service_booking', pg_temp.id('job')) $q$) $$;
select is(pg_temp.enqueue_update(), 'succeeded', 'psh_new_update_written');
select is(pg_temp.push_count(), (select n from counts) + 1, 'psh_new_update_pushed_once');
select is(pg_temp.enqueue_update(), 'succeeded', 'psh_repeat_of_same_notification_accepted_quietly');
select is(pg_temp.push_count(), (select n from counts) + 1, 'psh_repeat_of_same_notification_not_pushed_again');
select ok((select prosrc ~* 'exception\s+when\s+others' from pg_proc where oid = 'public.notifications_queue_push()'::regprocedure),
          'psh_queue_failure_never_blocks_the_action');

-- ---------- 6) Browser subscriptions: who may register what ----------
select test_helpers.act_as_anon();
select is(test_helpers.attempt(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, pg_temp.fcm(1), pg_temp.p256dh(), pg_temp.auth_secret())),
          '42501', 'psh_anon_cannot_register_browser');
select test_helpers.act_as(pg_temp.id('c1'));
select is((select string_agg(test_helpers.attempt(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, e, pg_temp.p256dh(), pg_temp.auth_secret())), ',')
           from unnest(array['https://evil.example/push', 'http://fcm.googleapis.com/fcm/send/x', 'https://fcm.googleapis.com.evil.example/x',
                             'https://fcm.googleapis.com@evil.example/x', 'https://fcm.googleapis.com:8443/x', 'https://evil.example/https://fcm.googleapis.com/x',
                             'https://notify.windows.com.evil.example/x', 'https://fcm.googleapis.com/', 'https://fcm.googleapis.com/a b']) e),
          '22023,22023,22023,22023,22023,22023,22023,22023,22023', 'psh_only_browser_push_services_accepted');
select is(test_helpers.attempt(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, pg_temp.fcm(1), 'A' || repeat('A', 86), pg_temp.auth_secret()))
          || ',' || test_helpers.attempt(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, pg_temp.fcm(1), pg_temp.p256dh(), 'short')),
          '22023,22023', 'psh_malformed_browser_keys_refused');
select is((select string_agg(test_helpers.attempt(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, e, pg_temp.p256dh(), pg_temp.auth_secret())), ',')
           from unnest(array[pg_temp.fcm(1), 'https://updates.push.services.mozilla.com/wpush/v2/gAAAA-psh', 'https://web.push.apple.com/QPsh-test',
                             'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA%2bpsh']) e),
          'succeeded,succeeded,succeeded,succeeded', 'psh_chrome_firefox_safari_edge_accepted');
select is(test_helpers.attempt($$ select count(*) from public.web_push_subscriptions $$), '42501', 'psh_client_cannot_read_subscriptions');
select is(test_helpers.attempt(format($$ insert into public.web_push_subscriptions (profile_id, endpoint, p256dh, auth_secret) values (%L, %L, %L, %L) $$,
            pg_temp.id('c1'), pg_temp.fcm(50), pg_temp.p256dh(), pg_temp.auth_secret())), '42501', 'psh_client_cannot_write_subscriptions_directly');
select test_helpers.act_as_service();
select is((select count(*)::int from public.web_push_subscriptions where profile_id = pg_temp.id('c1')), 4, 'psh_four_browsers_saved_for_c1');

-- The same browser signing in to another account moves to that account; nobody removes another account's browser.
select test_helpers.act_as(pg_temp.id('c2'));
select lives_ok(format($$ select public.register_web_push_subscription(%L, %L, %L) $$, pg_temp.fcm(1), pg_temp.p256dh(), pg_temp.auth_secret()),
                'psh_c2_registers_same_browser');
select test_helpers.act_as(pg_temp.id('c1'));
select lives_ok(format($$ select public.remove_web_push_subscription(%L) $$, pg_temp.fcm(1)), 'psh_c1_remove_of_moved_browser_is_quiet');
select test_helpers.act_as_service();
select is((select profile_id from public.web_push_subscriptions where endpoint = pg_temp.fcm(1)), pg_temp.id('c2'), 'psh_browser_moved_to_c2_and_kept');
select test_helpers.act_as(pg_temp.id('c2'));
select lives_ok(format($$ select public.remove_web_push_subscription(%L) $$, pg_temp.fcm(1)), 'psh_c2_removes_own_browser');
select test_helpers.act_as_service();
select is((select count(*)::int from public.web_push_subscriptions where endpoint = pg_temp.fcm(1)), 0, 'psh_browser_removed');

-- At most ten browsers per account: the one seen longest ago gives way.
select test_helpers.act_as(pg_temp.id('c2'));
select count(public.register_web_push_subscription(pg_temp.fcm(n), pg_temp.p256dh(), pg_temp.auth_secret())) as made from generate_series(10, 19) n;
select test_helpers.act_as_service();
update public.web_push_subscriptions set last_seen_at = now() - interval '1 day' where endpoint = pg_temp.fcm(12);
select test_helpers.act_as(pg_temp.id('c2'));
select public.register_web_push_subscription(pg_temp.fcm(20), pg_temp.p256dh(), pg_temp.auth_secret());
select test_helpers.act_as_service();
select is((select count(*)::int || ',' || count(*) filter (where endpoint = pg_temp.fcm(12))::int || ',' || count(*) filter (where endpoint = pg_temp.fcm(20))::int
           from public.web_push_subscriptions where profile_id = pg_temp.id('c2')), '10,0,1', 'psh_eleventh_browser_evicts_oldest');

-- ---------- 7) Only the sender reads them; they go with the account ----------
select set_config('request.jwt.claims', json_build_object('role', 'service_role')::text, true);
select set_config('role', 'service_role', true);
select is((select count(*)::int from public.web_push_subscriptions where profile_id = pg_temp.id('c2')), 10, 'psh_sender_reads_subscriptions');
select throws_ok(format($$ update public.web_push_subscriptions set profile_id = %L $$, pg_temp.id('c1')), '42501', null,
                 'psh_sender_cannot_update');
select throws_ok(format($$ insert into public.web_push_subscriptions (profile_id, endpoint, p256dh, auth_secret) values (%L, %L, %L, %L) $$,
                 pg_temp.id('c1'), pg_temp.fcm(60), pg_temp.p256dh(), pg_temp.auth_secret()), '42501', null, 'psh_sender_cannot_insert');
select lives_ok(format($$ delete from public.web_push_subscriptions where endpoint = %L $$, pg_temp.fcm(20)), 'psh_sender_prunes_a_gone_browser');
select set_config('role', 'none', true);
select test_helpers.act_as_service();
delete from auth.users where id = pg_temp.id('c2');
select is((select count(*)::int from public.web_push_subscriptions where profile_id = pg_temp.id('c2')), 0, 'psh_browsers_go_with_the_account');

-- ---------- 8) Grants ----------
select ok((select c.relrowsecurity and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = 'web_push_subscriptions')
           from pg_class c where c.oid = 'public.web_push_subscriptions'::regclass), 'psh_subscriptions_rls_on_without_policies');
create function pg_temp.privs(p_role text) returns text language sql stable as $$
  select coalesce(string_agg(p, ' ' order by p), '-')
  from unnest(array['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) p
  where has_table_privilege(p_role, 'public.web_push_subscriptions', p) $$;
select is(pg_temp.privs('public') || ';' || pg_temp.privs('anon') || ';' || pg_temp.privs('authenticated') || ';' || pg_temp.privs('service_role'),
          '-;-;-;DELETE SELECT', 'psh_subscription_table_grants_are_exact');
select is((select string_agg(r || ':' || f || '=' || has_function_privilege(r, f::regprocedure, 'execute')::text, ' ' order by f, r)
           from unnest(array['anon', 'authenticated', 'service_role']) r,
                unnest(array['public.register_web_push_subscription(text,text,text)', 'public.remove_web_push_subscription(text)',
                             'public.notifications_queue_push()', 'public.web_push_endpoint_is_allowed(text)']) f),
          'anon:public.notifications_queue_push()=false authenticated:public.notifications_queue_push()=false service_role:public.notifications_queue_push()=false '
          || 'anon:public.register_web_push_subscription(text,text,text)=false authenticated:public.register_web_push_subscription(text,text,text)=true service_role:public.register_web_push_subscription(text,text,text)=false '
          || 'anon:public.remove_web_push_subscription(text)=false authenticated:public.remove_web_push_subscription(text)=true service_role:public.remove_web_push_subscription(text)=false '
          || 'anon:public.web_push_endpoint_is_allowed(text)=false authenticated:public.web_push_endpoint_is_allowed(text)=false service_role:public.web_push_endpoint_is_allowed(text)=false',
          'psh_function_grants_are_exact');

select * from finish();
rollback;
