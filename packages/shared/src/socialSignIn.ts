/**
 * Sign in with Google through Supabase Auth: reading the address Supabase sends the browser or app back to, and turning its
 * errors into messages people understand. No DOM or React here, so the website and the mobile app share it.
 */

export type SocialSignInRedirect =
  | { readonly kind: 'none' }
  /** PKCE flow (mobile): exchange this code with the client that started the sign-in. */
  | { readonly kind: 'code'; readonly code: string }
  /** Implicit flow (website): supabase-js reads these itself; listed so callers can tell a success from nothing. */
  | { readonly kind: 'tokens' }
  | { readonly kind: 'error'; readonly message: string; readonly isCancelled: boolean }

export const SOCIAL_SIGN_IN_MESSAGES = {
  cancelled: 'Google sign-in was cancelled. You can try again, or use your email and password.',
  offline: 'You seem to be offline. Check your connection and try again.',
  notAvailable: 'Google sign-in is not available right now. Use your email and password, or try again later.',
  accountConflict:
    'This Google email already belongs to a WashLink account that cannot be joined automatically. Sign in with your email and password instead.',
  signUpClosed: 'New accounts cannot be created right now. If you already have an account, sign in with your email and password.',
  emailNotVerified: 'Google has not verified this email address yet. Verify it with Google, then try again.',
  expired: 'Your sign-in took too long or expired. Please try again.',
  server: 'We could not finish signing you in. Please try again in a moment.',
  generic: 'Google sign-in did not work. Please try again.',
} as const

const CONFLICT_CODES = new Set(['email_exists', 'identity_already_exists', 'user_already_exists', 'email_conflict_identity_not_deletable'])
const NOT_AVAILABLE_CODES = new Set([
  'provider_disabled', 'oauth_provider_not_supported', 'bad_oauth_callback', 'bad_oauth_state', 'validation_failed', 'invalid_request',
  'unauthorized_client', 'redirect_uri_mismatch',
])
const EXPIRED_CODES = new Set(['flow_state_expired', 'flow_state_not_found', 'session_expired', 'refresh_token_not_found', 'bad_jwt'])

/** The message for an error reported on the redirect (or by supabase-js), from the most specific field to the least. */
export function socialSignInErrorMessage(error: string | null, errorCode: string | null, description: string | null): string {
  const code = (errorCode ?? '').toLowerCase()
  const kind = (error ?? '').toLowerCase()
  const text = description ?? ''
  if (kind === 'access_denied' || code === 'access_denied' || /cancel|denied by (the )?user/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.cancelled
  }
  if (code === 'signup_disabled' || /signups? not allowed|sign-?ups? (are )?disabled/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.signUpClosed
  }
  if (CONFLICT_CODES.has(code) || /already (been )?(registered|exists|linked)/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.accountConflict
  }
  if (code === 'provider_email_needs_verification' || code === 'email_not_confirmed' || /email.*(not|un)verified/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.emailNotVerified
  }
  if (EXPIRED_CODES.has(code) || /expired/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.expired
  }
  if (NOT_AVAILABLE_CODES.has(code) || NOT_AVAILABLE_CODES.has(kind) || /provider is not enabled|unsupported provider|redirect/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.notAvailable
  }
  if (kind === 'server_error' || kind === 'temporarily_unavailable' || code === 'unexpected_failure' || /database error/i.test(text)) {
    return SOCIAL_SIGN_IN_MESSAGES.server
  }
  return SOCIAL_SIGN_IN_MESSAGES.generic
}

function paramsOf(part: string): URLSearchParams {
  return new URLSearchParams(part.replace(/^[?#]/, ''))
}

/**
 * Reads a redirect address such as https://site/?code=..., https://site/#access_token=... or
 * washlink://auth-callback?error=access_denied&error_description=... Errors can be in the query or the fragment.
 */
export function readSocialSignInRedirect(address: string): SocialSignInRedirect {
  const hashIndex = address.indexOf('#')
  const beforeHash = hashIndex === -1 ? address : address.slice(0, hashIndex)
  const queryIndex = beforeHash.indexOf('?')
  const query = paramsOf(queryIndex === -1 ? '' : beforeHash.slice(queryIndex))
  const fragment = paramsOf(hashIndex === -1 ? '' : address.slice(hashIndex))
  const read = (name: string): string | null => query.get(name) ?? fragment.get(name)
  const error = read('error')
  const errorCode = read('error_code')
  const description = read('error_description')
  if (error !== null || errorCode !== null) {
    const message = socialSignInErrorMessage(error, errorCode, description)
    return { kind: 'error', message, isCancelled: message === SOCIAL_SIGN_IN_MESSAGES.cancelled }
  }
  const code = read('code')
  if (code !== null && code !== '') {
    return { kind: 'code', code }
  }
  if (fragment.get('access_token') !== null && fragment.get('refresh_token') !== null) {
    return { kind: 'tokens' }
  }
  return { kind: 'none' }
}

/** The redirect error parameters, so an app can remove them from its address bar after showing the message. */
export const SOCIAL_SIGN_IN_ERROR_PARAMETERS = ['error', 'error_code', 'error_description'] as const

/** Which ways a person can sign in, from Supabase's user.app_metadata.providers (or identities). */
export interface SignInMethods {
  readonly hasPassword: boolean
  readonly hasGoogle: boolean
}

export function signInMethodsFrom(providers: readonly unknown[] | undefined): SignInMethods {
  const names = new Set((providers ?? []).filter((p): p is string => typeof p === 'string').map((p) => p.toLowerCase()))
  return { hasPassword: names.has('email'), hasGoogle: names.has('google') }
}

function decodeBase64Url(value: string): string | null {
  const atob = (globalThis as { atob?: (data: string) => string }).atob
  if (atob === undefined) {
    return null
  }
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  const binary = atob(base64)
  return decodeURIComponent(Array.from(binary, (character) => `%${character.charCodeAt(0).toString(16).padStart(2, '0')}`).join(''))
}

/**
 * Whether the session's access token records a sign-in by one of these methods (Supabase's amr claim, e.g. password or
 * oauth) within the last maxAgeSeconds. Only for the screen: delete_my_account checks the same claim on the server.
 */
export function hasRecentSignIn(accessToken: string, methods: readonly string[], nowSeconds: number = Date.now() / 1000, maxAgeSeconds = 300): boolean {
  const payload = accessToken.split('.')[1]
  if (payload === undefined || payload === '') {
    return false
  }
  try {
    const decoded = decodeBase64Url(payload)
    const claims: unknown = decoded === null ? null : JSON.parse(decoded)
    const amr = typeof claims === 'object' && claims !== null ? (claims as { amr?: unknown }).amr : undefined
    if (!Array.isArray(amr)) {
      return false
    }
    return amr.some((entry: unknown) => {
      const { method, timestamp } = (typeof entry === 'object' && entry !== null ? entry : {}) as { method?: unknown; timestamp?: unknown }
      return typeof method === 'string' && methods.includes(method) && typeof timestamp === 'number'
        && timestamp >= nowSeconds - maxAgeSeconds && timestamp <= nowSeconds + 60
    })
  } catch {
    return false
  }
}

/** The phone rule finish_account_setup applies on the server, so the form can say what is wrong before sending. */
export function accountSetupPhoneProblem(phone: string): string | null {
  const trimmed = phone.trim()
  if (!/^[0-9+() -]{7,20}$/.test(trimmed) || trimmed.replace(/[^0-9]/g, '').length < 7) {
    return 'Enter a phone number washers can call, for example 0917 123 4567.'
  }
  return null
}

export function accountSetupNameProblem(name: string): string | null {
  const length = name.trim().length
  return length < 2 || length > 120 ? 'Enter your full name.' : null
}
