import type { ReactElement } from 'react'
import { RedirectReplacingHistory } from '../src/lib/navigation'

/**
 * Where Google sign-in returns (washlink://auth-callback). The sign-in itself is finished by signInWithGoogle, which reads
 * this address from the browser session; on Android the address can also open this screen, so it just goes home, with
 * the sign-in screens taken out of the history.
 */
export default function AuthCallback(): ReactElement {
  return <RedirectReplacingHistory href="/" />
}
