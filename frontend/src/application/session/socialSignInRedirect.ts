import { readSocialSignInRedirect, SOCIAL_SIGN_IN_ERROR_PARAMETERS } from '@washlink/shared'

let pendingMessage: string | null = null

/**
 * Runs once at start-up, before the Supabase client is created. When Google or Supabase Auth sent the browser back with an
 * error (sign-in cancelled, provider not set up, account conflict...), keeps a message for the app to show and removes the
 * error from the address bar, so a reload or a shared link does not show it again. A successful sign-in is left alone:
 * supabase-js reads its tokens from the address itself.
 */
export function captureSocialSignInRedirect(location: Location = window.location, history: History = window.history): void {
  const result = readSocialSignInRedirect(location.href)
  if (result.kind !== 'error') {
    return
  }
  pendingMessage = result.message
  const address = new URL(location.href)
  const fragment = new URLSearchParams(address.hash.replace(/^#/, ''))
  for (const name of SOCIAL_SIGN_IN_ERROR_PARAMETERS) {
    address.searchParams.delete(name)
    fragment.delete(name)
  }
  address.hash = fragment.toString()
  history.replaceState(history.state, '', `${address.pathname}${address.search}${address.hash}`)
}

/** The message from a failed Google sign-in, once. */
export function takeSocialSignInRedirectMessage(): string | null {
  const message = pendingMessage
  pendingMessage = null
  return message
}
