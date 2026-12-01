-- =============================================================
-- WashLink PUSH-1: phone and browser alerts for important booking events, even when the app or site is closed.
--
-- 1) Registry: a category may now be marked external_delivery = 'push' (D-61 widened by this reviewed migration; 'email' and
--    'sms' are still refused). Exactly three categories push:
--      service_booking.request  a washer has a new job offer
--      service_booking.update   accepted, on the way, arrived, started, complete, cancelled, expired, no washer
--      service_booking.message  the other person on a booking sent a chat message
--    Everything else stays in-app only, as before. The text of every push is the in-app notification's own title and body,
--    which notification_text_is_safe already keeps free of e-mail addresses and phone numbers.
-- 2) web_push_subscriptions: a browser's Web Push subscription for the signed-in account. Written only through
--    register_web_push_subscription / remove_web_push_subscription (definer, the caller's own rows only). The endpoint must be
--    on one of the browsers' own push services (Chrome/FCM, Firefox, Safari, Edge/WNS), so the sender can never be pointed at
--    another server. service_role may read and delete (the sender needs both, as for device_push_tokens). No client reads
--    the table. Rows go with the account (on delete cascade).
-- 3) notifications_queue_push: after a notification is written in a push category, pg_net calls the send-service-push Edge
--    Function with that row. The function URL and the shared secret are read from Vault (washlink_push_function_url,
--    washlink_push_webhook_secret), which a person sets; without both, nothing is sent. The call is queued in the same
--    transaction and only leaves after commit. Any failure here raises a WARNING and never blocks the booking action or drops
--    the in-app notification. A job offer carries its expiry, so the sender can drop it once the offer has lapsed.
--
-- Changes existing objects only around the registry: its external_delivery CHECK is widened, three rows change from 'never'
-- to 'push', and notifications_guard_registered_category accepts 'push' as well as 'never' (otherwise unchanged from w12b).
-- No other existing function, table or grant changes. Idempotent.
-- Needs the pg_net and supabase_vault extensions (both shipped with Supabase; pg_net is enabled here if it is not yet).
-- =============================================================

create extension if not exists pg_net;

-- -------------------------------------------------------------
-- 1) Registry: allow 'push' and turn it on for the three booking categories
-- -------------------------------------------------------------
alter table public.notification_categories drop constraint if exists notification_categories_external_delivery_check;
alter table public.notification_categories add constraint notification_categories_external_delivery_check
  check (external_delivery in ('never', 'push'));

update public.notification_categories set external_delivery = 'push'
  where category in ('service_booking.request', 'service_booking.update', 'service_booking.message')
    and external_delivery <> 'push';

comment on table public.notification_categories is
  'W12: registry of every in-app notification category (P80). Each notification must match a row (category, key prefix, subject type). external_delivery is never, or push for the categories that also alert a phone or browser (PUSH-1). Changed only by migrations / trusted SQL.';

-- The W12 registered-category guard refused every category whose external_delivery was not 'never' (fail closed for D-61).
-- It now accepts 'push' as well; every other check is exactly as in w12b. Without this, the three push categories would lose
-- their in-app notifications too.
create or replace function public.notifications_guard_registered_category()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  reg public.notification_categories;
begin
  if exists (select 1 from public.notifications n where n.recipient_id = new.recipient_id and n.idempotency_key = new.idempotency_key) then
    return new;   -- a repeat: ON CONFLICT DO NOTHING discards it, a plain insert fails on the W3 unique constraint
  end if;
  select * into reg from public.notification_categories c where c.category = new.category;
  if reg.id is null
     or reg.external_delivery not in ('never', 'push')
     or not coalesce(split_part(new.idempotency_key, ':', 1) = any (reg.key_prefixes), false)
     or (new.subject_type is null) <> (reg.subject_types is null)
     or (new.subject_type is not null and not coalesce(new.subject_type = any (reg.subject_types), false)) then
    raise exception 'W12: notification category or key is not registered.' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function public.notifications_guard_registered_category() from public, anon, authenticated, service_role;

-- -------------------------------------------------------------
-- 2) Browser subscriptions
-- -------------------------------------------------------------
-- The browsers' own push services only. The host must be followed directly by '/', so no user-info, port or look-alike host.
create or replace function public.web_push_endpoint_is_allowed(p_endpoint text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_endpoint is not null
    and char_length(p_endpoint) <= 1024
    and p_endpoint ~ '^https://(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]{1,63}\.notify\.windows\.com)/[!-~]+$';
$$;

create table if not exists public.web_push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid not null references public.profiles(id) on delete cascade,
  endpoint text not null,
  -- The browser's P-256 public key (65 bytes, uncompressed) and auth secret (16 bytes), base64url without padding.
  p256dh text not null,
  auth_secret text not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  constraint web_push_subscriptions_endpoint_unique unique (endpoint),
  constraint web_push_subscriptions_endpoint_check check (public.web_push_endpoint_is_allowed(endpoint)),
  constraint web_push_subscriptions_p256dh_check check (p256dh ~ '^B[A-Za-z0-9_-]{86}$'),
  constraint web_push_subscriptions_auth_secret_check check (auth_secret ~ '^[A-Za-z0-9_-]{22}$')
);
create index if not exists web_push_subscriptions_profile_idx on public.web_push_subscriptions (profile_id);

comment on table public.web_push_subscriptions is
  'PUSH-1: Web Push subscriptions, one per browser, for the signed-in account. Written only by register_/remove_web_push_subscription. Read and pruned only by the send-service-push Edge Function (service_role).';

alter table public.web_push_subscriptions enable row level security;
revoke all on table public.web_push_subscriptions from public, anon, authenticated, service_role;
grant select, delete on table public.web_push_subscriptions to service_role;

-- The same browser signing in to another account moves to that account. At most ten browsers per account: the one seen
-- longest ago gives way, as for phones.
create or replace function public.register_web_push_subscription(p_endpoint text, p_p256dh text, p_auth text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if not public.web_push_endpoint_is_allowed(p_endpoint)
     or p_p256dh is null or p_p256dh !~ '^B[A-Za-z0-9_-]{86}$'
     or p_auth is null or p_auth !~ '^[A-Za-z0-9_-]{22}$' then
    raise exception 'This browser could not be registered for notifications.' using errcode = '22023';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('web_push_subscriptions:' || auth.uid()::text, 0));
  insert into public.web_push_subscriptions (profile_id, endpoint, p256dh, auth_secret)
    values (auth.uid(), p_endpoint, p_p256dh, p_auth)
    on conflict (endpoint) do update set profile_id = auth.uid(), p256dh = excluded.p256dh, auth_secret = excluded.auth_secret,
      last_seen_at = now();
  delete from public.web_push_subscriptions w where w.id in (
    select o.id from public.web_push_subscriptions o where o.profile_id = auth.uid() and o.endpoint <> p_endpoint
      order by o.last_seen_at desc, o.created_at desc, o.id offset 9);
end;
$$;

create or replace function public.remove_web_push_subscription(p_endpoint text)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  delete from public.web_push_subscriptions where endpoint = p_endpoint and profile_id = auth.uid();
end;
$$;

revoke all on function public.web_push_endpoint_is_allowed(text) from public, anon, authenticated, service_role;
revoke all on function public.register_web_push_subscription(text, text, text), public.remove_web_push_subscription(text)
  from public, anon, service_role;
grant execute on function public.register_web_push_subscription(text, text, text), public.remove_web_push_subscription(text)
  to authenticated;

-- -------------------------------------------------------------
-- 3) Hand each new push-category notification to the sender
-- -------------------------------------------------------------
create or replace function public.notifications_queue_push()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  function_url text;
  webhook_secret text;
  offer_expires_at timestamptz;
begin
  if not exists (select 1 from public.notification_categories c
                 where c.category = new.category and c.external_delivery = 'push') then
    return null;
  end if;
  begin
    select s.decrypted_secret into function_url from vault.decrypted_secrets s where s.name = 'washlink_push_function_url';
    select s.decrypted_secret into webhook_secret from vault.decrypted_secrets s where s.name = 'washlink_push_webhook_secret';
    if function_url is null or function_url !~ '^https?://[^[:space:]]+$' or coalesce(webhook_secret, '') = '' then
      return null;
    end if;
    if new.category = 'service_booking.request' then
      select d.expires_at into offer_expires_at from public.dispatch_requests d
        where d.booking_id = new.subject_id and d.worker_id = new.recipient_id and d.status = 'offered';
    end if;
    perform net.http_post(
      url := function_url,
      body := jsonb_build_object('record', jsonb_build_object(
        'id', new.id, 'recipient_id', new.recipient_id, 'category', new.category, 'title', new.title, 'body', new.body,
        'subject_type', new.subject_type, 'subject_id', new.subject_id, 'created_at', new.created_at,
        'expires_at', offer_expires_at)),
      headers := jsonb_build_object('Content-Type', 'application/json', 'x-webhook-secret', webhook_secret),
      timeout_milliseconds := 10000);
  exception when others then
    raise warning 'notifications_queue_push: push not queued (%)', sqlstate;
  end;
  return null;
end;
$$;

revoke all on function public.notifications_queue_push() from public, anon, authenticated, service_role;

drop trigger if exists notifications_queue_push on public.notifications;
create trigger notifications_queue_push
  after insert on public.notifications
  for each row execute function public.notifications_queue_push();

notify pgrst, 'reload schema';

-- ROLLBACK (run as one transaction):
-- begin;
-- drop trigger if exists notifications_queue_push on public.notifications;
-- drop function if exists public.notifications_queue_push();
-- drop function if exists public.register_web_push_subscription(text, text, text), public.remove_web_push_subscription(text);
-- drop table if exists public.web_push_subscriptions;
-- drop function if exists public.web_push_endpoint_is_allowed(text);
-- update public.notification_categories set external_delivery = 'never' where external_delivery <> 'never';
-- alter table public.notification_categories drop constraint if exists notification_categories_external_delivery_check;
-- alter table public.notification_categories add constraint notification_categories_external_delivery_check
--   check (external_delivery = 'never');
-- (then re-run notifications_guard_registered_category from 2026_10_30_w12b_notification_category_registry.sql)
-- notify pgrst, 'reload schema';
-- commit;
-- pg_net is left enabled; drop it only if nothing else uses it (drop extension pg_net).
-- Remove the two Vault secrets by hand if they were set (delete from vault.secrets where name in (...)).
