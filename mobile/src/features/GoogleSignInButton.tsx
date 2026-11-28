import { useRef, useState, type ReactElement } from 'react'
import { Image } from 'react-native'
import { signInWithGoogle, type GoogleSignInResult } from '../lib/googleSignIn'
import { featureFlags } from '../lib/featureFlags'
import { Body, Button, Notice } from '../ui'

const googleLogo = require('../../assets/google-g.png') as number

interface GoogleSignInButtonProps {
  /** Called after a successful sign-in, for example to go home. */
  readonly onSignedIn?: () => void
  readonly note?: string
}

/**
 * "Continue with Google". Shown only when the release flag is on (after Google is enabled in Supabase Auth). While the browser
 * is open it shows a spinner and ignores further taps; a cancel is quiet, any other failure is explained.
 */
export function GoogleSignInButton({ onSignedIn, note }: GoogleSignInButtonProps): ReactElement | null {
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const isPendingRef = useRef(false)

  if (!featureFlags.isGoogleSignInEnabled) {
    return null
  }

  const press = async (): Promise<void> => {
    if (isPendingRef.current) {
      return
    }
    isPendingRef.current = true
    setIsBusy(true)
    setError(null)
    const result: GoogleSignInResult = await signInWithGoogle()
    isPendingRef.current = false
    setIsBusy(false)
    if (result.kind === 'error') {
      setError(result.message)
    } else if (result.kind === 'signed_in') {
      onSignedIn?.()
    }
  }

  return (
    <>
      <Button
        label="Continue with Google"
        variant="secondary"
        isLoading={isBusy}
        icon={<Image source={googleLogo} style={{ width: 20, height: 20 }} accessibilityIgnoresInvertColors />}
        onPress={(): void => void press()}
      />
      {note !== undefined ? <Body muted>{note}</Body> : null}
      <Notice tone="error" message={error} />
      <Body muted>or use your email</Body>
    </>
  )
}
