import { describe, expect, it } from 'vitest'
import {
  accountSetupNameProblem,
  accountSetupPhoneProblem,
  hasRecentSignIn,
  readSocialSignInRedirect,
  signInMethodsFrom,
  SOCIAL_SIGN_IN_MESSAGES,
  socialSignInErrorMessage,
} from '@washlink/shared'

function tokenWith(claims: Record<string, unknown>): string {
  const encode = (value: unknown): string => btoa(JSON.stringify(value)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(claims)}.signature`
}

describe('reading the address Google sign-in returns to', () => {
  it('finds nothing on an ordinary address', () => {
    expect(readSocialSignInRedirect('https://washlink.example/')).toEqual({ kind: 'none' })
    expect(readSocialSignInRedirect('https://washlink.example/?tab=account')).toEqual({ kind: 'none' })
  })

  it('reads a PKCE code (mobile) and implicit tokens (website)', () => {
    expect(readSocialSignInRedirect('washlink://auth-callback?code=abc-123')).toEqual({ kind: 'code', code: 'abc-123' })
    expect(readSocialSignInRedirect('https://washlink.example/#access_token=a&refresh_token=r&token_type=bearer')).toEqual({ kind: 'tokens' })
  })

  it('treats a cancel as a cancel, in the query or the fragment', () => {
    for (const address of [
      'https://washlink.example/?error=access_denied&error_description=The+user+denied+the+request',
      'https://washlink.example/#error=access_denied&error_code=access_denied',
      'washlink://auth-callback?error=access_denied',
    ]) {
      expect(readSocialSignInRedirect(address)).toEqual({ kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.cancelled, isCancelled: true })
    }
  })

  it('explains a provider that is not set up without exposing the raw error', () => {
    const result = readSocialSignInRedirect('https://washlink.example/?error=invalid_request&error_code=validation_failed&error_description=Unsupported+provider%3A+provider+is+not+enabled')
    expect(result).toEqual({ kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.notAvailable, isCancelled: false })
  })

  it('an error wins over a code in the same address', () => {
    expect(readSocialSignInRedirect('washlink://auth-callback?code=abc&error=server_error').kind).toBe('error')
  })
})

describe('error messages', () => {
  it.each([
    [null, 'email_exists', null, SOCIAL_SIGN_IN_MESSAGES.accountConflict],
    [null, 'identity_already_exists', null, SOCIAL_SIGN_IN_MESSAGES.accountConflict],
    [null, null, 'User already registered', SOCIAL_SIGN_IN_MESSAGES.accountConflict],
    [null, 'signup_disabled', null, SOCIAL_SIGN_IN_MESSAGES.signUpClosed],
    [null, 'provider_disabled', null, SOCIAL_SIGN_IN_MESSAGES.notAvailable],
    [null, 'bad_oauth_state', null, SOCIAL_SIGN_IN_MESSAGES.notAvailable],
    [null, 'flow_state_expired', null, SOCIAL_SIGN_IN_MESSAGES.expired],
    [null, 'provider_email_needs_verification', null, SOCIAL_SIGN_IN_MESSAGES.emailNotVerified],
    ['server_error', null, 'Database error saving new user', SOCIAL_SIGN_IN_MESSAGES.server],
    ['something_new', null, 'internal detail: relation "x" does not exist', SOCIAL_SIGN_IN_MESSAGES.generic],
  ])('%s / %s / %s', (error, code, description, expected) => {
    expect(socialSignInErrorMessage(error, code, description)).toBe(expected)
  })

  it('never passes the raw description through', () => {
    expect(socialSignInErrorMessage('server_error', null, 'pq: duplicate key value violates unique constraint')).not.toContain('pq:')
  })
})

describe('sign-in methods', () => {
  it('reads Supabase providers', () => {
    expect(signInMethodsFrom(['email'])).toEqual({ hasPassword: true, hasGoogle: false })
    expect(signInMethodsFrom(['google'])).toEqual({ hasPassword: false, hasGoogle: true })
    expect(signInMethodsFrom(['email', 'google'])).toEqual({ hasPassword: true, hasGoogle: true })
    expect(signInMethodsFrom(undefined)).toEqual({ hasPassword: false, hasGoogle: false })
    expect(signInMethodsFrom([42, null, 'GOOGLE'])).toEqual({ hasPassword: false, hasGoogle: true })
  })
})

describe('account setup rules (the same as finish_account_setup on the server)', () => {
  it('accepts real phone numbers and refuses the rest', () => {
    expect(accountSetupPhoneProblem('0917 123 4567')).toBeNull()
    expect(accountSetupPhoneProblem('+63 917 222 3333')).toBeNull()
    expect(accountSetupPhoneProblem('12')).not.toBeNull()
    expect(accountSetupPhoneProblem('call me maybe')).not.toBeNull()
    expect(accountSetupPhoneProblem('++++++++')).not.toBeNull()
  })

  it('needs a name of 2 to 120 characters', () => {
    expect(accountSetupNameProblem('Gina Google')).toBeNull()
    expect(accountSetupNameProblem(' G ')).not.toBeNull()
    expect(accountSetupNameProblem('x'.repeat(121))).not.toBeNull()
  })
})

describe('recent sign-in in the access token', () => {
  const now = 1_800_000_000

  it('sees a Google sign-in from the last 5 minutes', () => {
    expect(hasRecentSignIn(tokenWith({ amr: [{ method: 'oauth', timestamp: now - 60 }] }), ['oauth'], now)).toBe(true)
  })

  it('ignores an old sign-in, another method, and malformed tokens', () => {
    expect(hasRecentSignIn(tokenWith({ amr: [{ method: 'oauth', timestamp: now - 600 }] }), ['oauth'], now)).toBe(false)
    expect(hasRecentSignIn(tokenWith({ amr: [{ method: 'otp', timestamp: now }] }), ['oauth'], now)).toBe(false)
    expect(hasRecentSignIn(tokenWith({ amr: 'oauth' }), ['oauth'], now)).toBe(false)
    expect(hasRecentSignIn('not-a-token', ['oauth'], now)).toBe(false)
    expect(hasRecentSignIn('a.%%%.c', ['oauth'], now)).toBe(false)
    expect(hasRecentSignIn('', ['oauth'], now)).toBe(false)
  })
})
