# Sign in with Google (SSO-1)

WashLink uses **Supabase Auth's own Google provider**. There is no separate login system and no new user table: a Google
sign-in creates the usual `auth.users` row and the usual `public.profiles` row, through the same trigger and role rules as an
email sign-up.

## What people see

| Situation | What happens |
| --- | --- |
| New person, "Continue with Google" | Google, then back to WashLink signed in, then **Finish setting up your account**: name (from Google), phone number, account type (only when more than one is offered) and, for customers, a home location. Then their dashboard. |
| Existing email/password account, same Gmail address | Supabase links Google to that account (the email is verified by Google). Same account, same role, same data; no setup screen. Both sign-in methods keep working. |
| Google sign-in cancelled, or Google not set up | Back on WashLink with a plain message ("Google sign-in was cancelled…", "Google sign-in is not available right now…"). |
| Session expired or revoked | "Your session has ended. Please sign in again." |
| Google-only account, Account → Delete | "Confirm with Google", then delete within 5 minutes (the server checks the fresh sign-in). On the phone it is one step. |
| Google-only account, Change password | Hidden; the profile says they sign in with Google. "Forgot password" still lets them add a password by email. |

## How it works

- **Website** (`frontend/`): `signInWithOAuth({ provider: 'google', redirectTo: <site>/, prompt: select_account })`. The browser
  leaves for Google and returns with the session in the address fragment, which supabase-js reads (its default flow, the
  same as password reset links). Errors in the return address are read once at start-up
  (`application/session/socialSignInRedirect.ts`), shown, and removed from the address bar.
- **Mobile** (`mobile/`): the system browser (`expo-web-browser`) with the **PKCE** flow on a short-lived client that keeps
  nothing (`src/lib/googleSignIn.ts`). Google returns to `washlink://auth-callback?code=…`; only the app holding the PKCE
  secret can exchange the code, so another app that registered the same scheme gains nothing. The session is then handed to
  the app's own client.
- **Database** (`supabase/migrations/2026_11_28_sso_google_sign_in.sql`):
  - `profiles.sign_up_completed_at` and `profiles.avatar_url`. Every existing profile and every email sign-up counts as
    completed. Both columns are protected: the app cannot write them directly.
  - A Google sign-up is always created as a **customer** with no phone (`apply_sign_in_provider_to_profile`); the provider
    never chooses the role. Only a picture served by `*.googleusercontent.com` is kept.
  - `finish_account_setup(role, name, phone)` runs once per Google account. The account type follows the email sign-up's
    rules: customer, shop owner, or washer **only while washer sign-up is open**; never super_admin.
  - If someone pre-registered another person's email and never confirmed it, and the owner then signs in with Google,
    Supabase Auth clears that account's password and other identities; this migration also resets the stranger's profile so
    the owner sets it up (`reset_profile_after_social_takeover_of_unconfirmed_account`).
  - Account deletion accepts a fresh Google sign-in (JWT `amr` method `oauth`) as well as a fresh password sign-in. A
    recovery or magic-link session is still refused.
- Row level security is unchanged. The role is still read only from `profiles`, never from what Google or the client sends.

## Security settings that must stay as they are

- **Authentication → Sign In / Providers → Confirm email: ON.** This is what makes automatic linking safe: an email/password
  account cannot be confirmed by someone who does not own the mailbox, and Supabase only links Google to an account with a
  matching **verified** email.
- **Allow manual linking: OFF.** The app has no "link Google to my account" screen.
- Never put the Google client secret or the Supabase service-role key in `frontend/` or `mobile/` (both ship to users).

## Manual setup (in this order)

1. **Live database:** apply `supabase/migrations/2026_11_28_sso_google_sign_in.sql` in the Supabase SQL Editor (one
   transaction), with the read-only checks used for SEC-2/SEC-3. The website needs these columns before its new code ships.
2. **Google Cloud Console** (console.cloud.google.com → APIs & Services):
   - OAuth consent screen: External; app name WashLink; your support email. While it is in *Testing*, add the Google
     accounts that may sign in as test users; publish it when you open sign-in to everyone.
   - Credentials → Create credentials → OAuth client ID → **Web application**:
     - Authorized JavaScript origins: `https://washlink-h7rc.onrender.com` (and `http://localhost:5173` for local work).
     - Authorized redirect URIs: `https://wkkqlugwuvenzapitkdt.supabase.co/auth/v1/callback`
       (and `http://127.0.0.1:54321/auth/v1/callback` for the local stack).
   - Keep the client ID and secret for the next step. Do not commit them or paste them in chat.
3. **Supabase dashboard** → Authentication:
   - Sign In / Providers → Google: enable, paste the client ID and secret, save.
   - URL Configuration → Redirect URLs: keep `https://washlink-h7rc.onrender.com/**`; add `washlink://auth-callback` for the
     mobile app.
4. **Website (Render)** → WashLink:
   - Environment: `VITE_FEATURE_GOOGLE_SIGN_IN=true`, then redeploy (Vite reads it at build time).
   - Headers: in `Content-Security-Policy`, add `https://*.googleusercontent.com` to `img-src` (profile pictures), as in
     `render.yaml`.
5. **Mobile (EAS):** set `EXPO_PUBLIC_FEATURE_GOOGLE_SIGN_IN=true` and make a **new build**: `expo-web-browser` is a new native
   module, so an update over the air is not enough.

## Local development

- `supabase/config.toml` has `[auth.external.google]` with `enabled = false`. To try it locally, create a Web client with the
  redirect URI `http://127.0.0.1:54321/auth/v1/callback`, export `SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_ID` and
  `SUPABASE_AUTH_EXTERNAL_GOOGLE_SECRET`, set `enabled = true` in your local copy, restart the stack, and set
  `VITE_FEATURE_GOOGLE_SIGN_IN=true` in `frontend/.env`.
- Automated tests do not need Google: `supabase/tests/database/j19_sso_google_sign_in.test.sql` creates the rows Supabase Auth
  writes for a Google sign-up, and the web and mobile tests replace the Supabase client.

## Status and test results (2026-11-28)

- **Live database:** the migration was applied in the SQL Editor after a read-only check showed the three replaced functions
  matched the repository byte for byte. The rollback that restores that state was tested on a local stack first. After it:
  every existing profile counts as completed, the new triggers are in place, only signed-in users can run
  `finish_account_setup`, and no helper is callable from the app. A Google sign-up simulated on live (rolled back) was
  created as a customer even though its metadata asked for super_admin, kept the Google name and picture, could not mark
  itself completed, and was completed by `finish_account_setup`.
- **Real Google sign-in against the live project** (the new website run locally, Google Cloud consent screen in Testing):

  | Case | Result |
  | --- | --- |
  | New customer through Google | Setup screen, then the customer dashboard; Google-only account (no password), customer, phone saved, picture saved, Home address saved |
  | Existing customer through Google | Linked by verified email to the existing account: no duplicate, role, phone and password kept |
  | Existing washer through Google | Linked to the existing washer account: still a washer, washer dashboard |
  | Sign out, then Google again | Back to the dashboard; sign-out clears the stored session |
  | Reload | Session kept |
  | Error on return (cancel) | Message shown, error removed from the address (a bug that hid it was fixed; see `useSocialSignInRedirectMessage`) |
  | Google-only account menu | No "Change password"; says the person signs in with Google |

- **Automated:** database 138 files / 3,945 tests; web 185 files / 648 tests, lint, type check and build; mobile type check
  and 43 tests. All pass.
- **Not tested on a device:** the mobile app (needs a new build). Washer sign-up through Google is refused while washer
  sign-up is closed, as for email sign-up (database test).
- **Open to everyone:** Google Cloud → Google Auth Platform → Audience → **Publish app**. Until then only the listed test
  users can sign in with Google.

## Rollback

- Turn the flags off (`VITE_FEATURE_GOOGLE_SIGN_IN`, `EXPO_PUBLIC_FEATURE_GOOGLE_SIGN_IN`) and disable Google in Supabase.
  Accounts already made with Google stay; their owners can use "Forgot password" to add a password.
- The database objects can stay. To remove them, follow the rollback notes at the end of the migration.
