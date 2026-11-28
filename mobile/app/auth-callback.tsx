import { Redirect } from 'expo-router'
import type { ReactElement } from 'react'

/**
 * Where Google sign-in returns (washlink://auth-callback). The sign-in itself is finished by signInWithGoogle, which reads
 * this address from the browser session; on Android the address can also open this screen, so it just goes home.
 */
export default function AuthCallback(): ReactElement {
  return <Redirect href="/" />
}
