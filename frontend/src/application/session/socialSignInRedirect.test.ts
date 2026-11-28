import { describe, expect, it, vi } from 'vitest'
import { SOCIAL_SIGN_IN_MESSAGES } from '@washlink/shared'
import { captureSocialSignInRedirect, takeSocialSignInRedirectMessage } from './socialSignInRedirect'

function fakeWindow(href: string): { location: Location; history: History; replaceState: ReturnType<typeof vi.fn> } {
  const replaceState = vi.fn()
  return { location: { href } as Location, history: { state: null, replaceState } as unknown as History, replaceState }
}

describe('a Google sign-in that comes back with an error', () => {
  it('keeps the message once and removes only the error from the address', () => {
    const { location, history, replaceState } = fakeWindow(
      'https://washlink.example/?tab=book&error=access_denied&error_code=access_denied&error_description=denied#x=1',
    )
    captureSocialSignInRedirect(location, history)
    expect(replaceState).toHaveBeenCalledWith(null, '', '/?tab=book#x=1')
    expect(takeSocialSignInRedirectMessage()).toBe(SOCIAL_SIGN_IN_MESSAGES.cancelled)
    expect(takeSocialSignInRedirectMessage()).toBeNull()
  })

  it('cleans an error carried in the fragment', () => {
    const { location, history, replaceState } = fakeWindow('https://washlink.example/#error=server_error&error_description=Database+error')
    captureSocialSignInRedirect(location, history)
    expect(replaceState).toHaveBeenCalledWith(null, '', '/')
    expect(takeSocialSignInRedirectMessage()).toBe(SOCIAL_SIGN_IN_MESSAGES.server)
  })

  it('leaves a successful sign-in alone for supabase-js to read', () => {
    const { location, history, replaceState } = fakeWindow('https://washlink.example/#access_token=a&refresh_token=r')
    captureSocialSignInRedirect(location, history)
    expect(replaceState).not.toHaveBeenCalled()
    expect(takeSocialSignInRedirectMessage()).toBeNull()
  })
})
