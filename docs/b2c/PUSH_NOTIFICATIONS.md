# Phone and browser alerts (PUSH-1)

Customers and washers get a sound and an alert for important booking events even when WashLink isn't open: on the phone with the
screen off or locked, and in the browser with the tab in the background or closed, where the browser allows it.

**Status: built and tested locally, never run end to end.** Nothing here has reached a real phone, a real browser push service,
the live database or Render. Every step in [Manual steps](#manual-steps) is still to do.

## Who hears what

| Event | Who | Category |
| --- | --- | --- |
| New job offer | The washer it was offered to | `service_booking.request` |
| Finding a washer, accepted, on the way, arrived, started, complete, cancelled, expired, no washer | The customer | `service_booking.update` |
| Booking cancelled or put back into search after a washer had it | That washer | `service_booking.update` |
| New chat message | The other person on the booking | `service_booking.message` |

Everything else (the closed-request notice, shop, training, contract and admin notifications) stays in the app's bell only. Shop
owners get no alerts: their accounts are paused while B2B is off, and shop bookings create no notifications.

Each alert's text is the in-app notification's own title and body. The database already keeps e-mail addresses and phone numbers
out of that text, and a chat alert says who wrote ("Ana sent you a message about your Basic wash"), never what they wrote. Phones
may show it on the lock screen, according to the person's own lock-screen settings.

## How it works

1. A booking action writes a row to `notifications`, as before (in-app bell).
2. `notification_categories.external_delivery = 'push'` marks the three categories above. For those, the trigger
   `notifications_queue_push` queues one `pg_net` call to the Edge Function `send-service-push`, with the row and a shared secret.
   The function URL and the secret are read from Vault. Without both Vault values nothing is sent. The call leaves only after
   the booking action commits, and a failure here never blocks the action or drops the in-app notification.
3. `send-service-push` checks the secret, then looks up only the recipient's phones (`device_push_tokens`) and browsers
   (`web_push_subscriptions`) with the service role, and sends:
   - **Phones, through Expo:** `sound: 'default'` (iOS), `priority: 'high'` (Android delivers at once, even to a locked, idle
     phone), the Android channel for the event, and a time to live (a job offer never outlives the offer; everything else waits up to six hours for a phone that is off).
   - **Browsers, through Web Push:** the message is encrypted for that browser alone (RFC 8291) and signed with the VAPID key
     (RFC 8292), with `Urgency: high` and the same time to live.
   It removes phones Expo reports as unregistered and browsers whose push service answers 404 or 410.
4. Tapping a phone alert opens only a screen on the app's allowed list (`/`, `/worker`, `/customer/bookings`). A browser alert
   always opens or focuses WashLink itself and never follows a link from the message.

### Sound and alert behaviour

| Where | App or site closed | App or site open and on screen |
| --- | --- | --- |
| Android app | Heads-up alert with the phone's default sound and vibration. Channels: **New job requests** (loudest), **Booking updates**, **Messages**. The person can change each in Android settings. | Alert banner with sound (`setNotificationHandler`) |
| iPhone app | Alert with the default sound | Banner with sound |
| Chrome, Edge, Firefox on a computer | System notification with the system sound, while the browser is running (it can be in the background with no WashLink tab) | The system notification is silent; the page plays a short chime and shows a toast |
| Chrome on Android | Notification with sound and vibration, also with the browser closed | Same as on a computer |
| Safari on iPhone and iPad | Only once WashLink is added to the Home Screen (iOS 16.4 or later) and opened from there; the card in the bell explains this | Same as on a computer |

A page that is open also plays the chime and shows a toast when a new notification arrives through its own refresh, whether or
not browser alerts are on.

### Turning browser alerts on

The bell's panel shows a **Browser alerts** card to customers and washers. The browser's permission prompt appears only after
the person clicks **Turn on alerts**. If they refuse, or the browser blocks the site, the card says how to allow it in the site
settings; nothing else changes. **Turn off alerts in this browser** removes the browser from the server and unsubscribes it.
Signing out removes the browser from the server too. When the same account signs in again in that browser, alerts come back by
themselves (as on the phone); another account signing in there never inherits them.

## Security

- The service role key and the VAPID **private** key are Supabase Edge Function secrets only. Neither is in `frontend/` or
  `mobile/`. The website holds only the VAPID public key.
- Recipients come from the notification row the database wrote, so a person only ever gets alerts about their own bookings and
  messages. The function trusts a caller only with the shared secret (compared in constant time).
- `web_push_subscriptions` has RLS on and no client grants. It is written only by `register_web_push_subscription` and
  `remove_web_push_subscription`, for the caller's own account, at most ten browsers each. Only `service_role` may read and
  delete it, as for `device_push_tokens`.
- Endpoints must be on the browsers' own push services (FCM, Mozilla, Apple, WNS), checked in the database and again in the
  function, so a client can't make the server send requests anywhere else.
- `pg_net` keeps a queued request, secret header included, in `net.http_request_queue` until it is sent, and keeps responses for
  a few hours in `net._http_response`. The function's response holds only counts.
- Supabase's own `pg_net` setup grants `anon` and `authenticated` execute on `net.http_post` (checked on the local stack,
  pg_net 0.20.4). The API exposes only the `public` and `graphql_public` schemas (`supabase/config.toml`), so no client can
  call it, and no `public` function runs SQL a client supplies. This migration leaves those grants as Supabase set them.

## What was tested

- **Database** (`supabase/tests/database/j19_psh1_push_delivery.test.sql`, 52 tests, plus the updated pins in `001`, `j17` and
  `j17_w12`), on a fresh local stack: exactly three categories push; nothing is queued without both Vault values, for another
  category, or for a repeat; one queued call per push notification, carrying the secret, the in-app text and the offer's expiry;
  a chat alert never carries the message; browser registration refuses look-alike and non-push-service endpoints and bad keys,
  moves a browser to the account now signed in, removes only the caller's own, caps ten per account; exact grants; rows go with
  the account. Full suite: 139 files, 3,997 tests, all pass.
- **Edge Function code** (Vitest, Node's Web Crypto): the encryption reproduces the RFC 8291 Appendix A message byte for byte,
  and messages with fresh keys decrypt as a browser would; the VAPID token verifies with the public key; Expo messages ask for
  sound, high priority and the right channel; stale-token handling; the function's category list matches the migration, its
  channels and routes match the app's, and its endpoint check matches the database's pattern. The Deno wrapper (`index.ts`)
  was only type-checked against a stand-in for the `Deno` global, because Deno isn't installed here.
- **Website** (Vitest): the opt-in steps against a fake browser (prompt only on click, refusal changes nothing, key rotation,
  sign-out, another account's leftover subscription dropped), the arrival chime logic, the alerts card, and `sw.js` run in a
  fake service worker scope (sound and vibration when nothing is on screen, silent with no vibration pattern when a page is,
  click opens only WashLink).
- **Mobile** (Jest, Expo modules mocked): channels created before the permission prompt, with the default sound, vibration and
  MAX importance for job requests; the old silent `bookings` channel deleted; a refusal fetches and saves no token.

**Not verified:** any real delivery. No Android or iOS device, emulator or Expo account was used; no browser subscribed to a real
push service; the function was never deployed; the trigger's `pg_net` call was queued but never sent (the test rolls it back).
Whether a locked phone wakes, which sound plays, and how each browser behaves can only be checked on real devices.

## Manual steps

Do them in this order. Each change to the live project or Render needs the owner's approval.

1. **Database.** Review `supabase/migrations/2026_11_30_psh_push_delivery.sql`, then apply it to the live project in the SQL
   Editor inside `begin; ... commit;`, as for earlier migrations. It enables `pg_net` if it is not on yet. Its rollback is at the
   end of the file. On its own it sends nothing.
2. **VAPID keys.** Run `node scripts/push/generate-vapid-keys.mjs` on your own computer. Keep the private key out of the
   repository and out of chats.
3. **Edge Function.** Deploy it and set its secrets (`SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase):

   ```bash
   supabase functions deploy send-service-push --no-verify-jwt
   supabase secrets set PUSH_WEBHOOK_SECRET=<long random value> \
     WEB_PUSH_VAPID_PUBLIC_KEY=<public key> WEB_PUSH_VAPID_PRIVATE_KEY=<private key> \
     WEB_PUSH_VAPID_SUBJECT=mailto:<an address you read>
   ```

   JWT checks are off because the trigger authenticates with `PUSH_WEBHOOK_SECRET`. If you turn on Expo's enhanced push
   security, also set `EXPO_ACCESS_TOKEN`.
4. **Vault.** In the SQL Editor, store where the trigger sends and the same secret as step 3:

   ```sql
   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/send-service-push', 'washlink_push_function_url');
   select vault.create_secret('<the PUSH_WEBHOOK_SECRET value>', 'washlink_push_webhook_secret');
   ```

   Alerts start from the next notification. To pause them, delete either secret (`delete from vault.secrets where name = ...`).
   Don't also add a dashboard database webhook for `send-service-push`, or every alert goes out twice.
5. **Website.** In Render → WashLink → Environment, set `VITE_WEB_PUSH_PUBLIC_KEY` to the public key and redeploy. No CSP
   change is needed: the browser talks to its push service itself.
6. **Mobile credentials and build.**
   - An Expo account and EAS project; set `EAS_PROJECT_ID` (see `mobile/README.md`).
   - Android: a Firebase project for `com.washlink.app`, and its FCM v1 service account key uploaded to EAS
     (`eas credentials`).
   - iOS: an Apple Developer account and an APNs key, managed by EAS.
   - A new native build (`eas build`): `app.config.ts` now sets the default notification channel, and push needs a build that
     has the credentials. The channel changes themselves are JavaScript.
7. **Check on real devices** before relying on it: an Android phone locked and idle, an iPhone, Chrome or Edge on a computer
   with no WashLink tab, Chrome on Android, and Safari from the Home Screen. Book as a customer, offer it to a washer, accept,
   go on the way, send a chat message, cancel. Then uninstall the app or block notifications on one device and confirm its
   token or subscription disappears after the next alert. `select * from net._http_response order by id desc limit 20;` shows
   the function's answers (counts only).

## Known limits

- `pg_net` doesn't retry. If the function is down when a notification is written, that alert is lost (the in-app notification is
  not). A delivery queue with retries would fix this.
- Chat alerts follow the in-app rule of at most one "New message" notification per booking every ten minutes, so a quick second
  message makes no second sound.
- Expo's delivery receipts aren't read, so a token that fails later (rather than at sending) is only removed by a later send.
- Sounds are the phone's or computer's default. A custom WashLink sound needs a bundled sound file and a new build. iOS
  "time-sensitive" alerts (which can break through Focus) need an extra entitlement and are not used.
- A browser alert needs the browser running on a computer. Safari on iPhone and iPad needs the Home Screen app.
- When a browser renews its subscription, the new one is saved the next time WashLink is opened there.
