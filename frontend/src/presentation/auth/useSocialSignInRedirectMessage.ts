import { useEffect } from 'react'
import { takeSocialSignInRedirectMessage } from '../../application/session/socialSignInRedirect'
import { applicationToast } from '../design/ui'

/**
 * Shows, once, why a Google sign-in came back without signing the person in (cancelled, not available, account conflict...).
 * The message is shown on the next tick: in the first render the toaster has not started listening yet, and a toast sent
 * then is lost. Clearing the timer on unmount keeps React's development double-start from showing it twice.
 */
export function useSocialSignInRedirectMessage(): void {
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const message = takeSocialSignInRedirectMessage()
      if (message !== null) {
        applicationToast.error(message)
      }
    }, 0)
    return (): void => {
      window.clearTimeout(timer)
    }
  }, [])
}
