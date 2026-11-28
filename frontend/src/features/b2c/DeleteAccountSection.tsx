import type { ReactElement } from 'react'
import { useEffect, useState } from 'react'
import { hasRecentSignIn, signInMethodsFrom } from '@washlink/shared'
import { markSignOutExpected } from '../../application/session/expectedSignOut'
import { getSupabaseClient } from '../../infrastructure/supabase/supabaseClient'
import { Button, Card, Input } from '../../presentation/design/ui'
import { errorMessage, getB2cApi } from './b2cApiClient'

const GOOGLE_CONFIRMATION_TOO_OLD = 'Your Google confirmation is more than 5 minutes old. Confirm with Google again, then delete.'

type Confirmation =
  | { readonly kind: 'checking' }
  /** Password accounts, and any account whose sign-in methods are unknown: the password prompt, as before. */
  | { readonly kind: 'password' }
  /** Accounts that sign in only with Google. fresh: signed in with Google in the last 5 minutes. */
  | { readonly kind: 'google'; readonly isFresh: boolean }

/**
 * The sign-in below is also what the database checks: delete_my_account needs a password or Google sign-in from the last
 * 5 minutes, and this client carries that fresh token into the call. The database still decides whether the account may be
 * deleted.
 */
export function DeleteAccountSection(): ReactElement {
  const [isOpen, setIsOpen] = useState(false)
  const [password, setPassword] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [confirmation, setConfirmation] = useState<Confirmation>({ kind: 'checking' })

  useEffect(() => {
    if (!isOpen) {
      return undefined
    }
    let isCurrent = true
    void getSupabaseClient().auth.getSession().then(({ data }) => {
      if (!isCurrent) {
        return
      }
      const appMetadata: unknown = data.session?.user.app_metadata
      const providers: unknown = typeof appMetadata === 'object' && appMetadata !== null
        ? (appMetadata as { readonly providers?: unknown }).providers
        : undefined
      const methods = signInMethodsFrom(Array.isArray(providers) ? providers : undefined)
      setConfirmation(methods.hasGoogle && !methods.hasPassword
        ? { kind: 'google', isFresh: hasRecentSignIn(data.session?.access_token ?? '', ['oauth']) }
        : { kind: 'password' })
    })
    return (): void => { isCurrent = false }
  }, [isOpen])

  const deleteAndSignOut = async (): Promise<void> => {
    await getB2cApi().deleteMyAccount()
    // The account is gone, so only this device's session needs clearing.
    markSignOutExpected()
    await getSupabaseClient().auth.signOut({ scope: 'local' })
  }

  const deleteWithPassword = async (): Promise<void> => {
    setIsBusy(true)
    setError(null)
    try {
      const client = getSupabaseClient()
      const { data } = await client.auth.getSession()
      const signIn = await client.auth.signInWithPassword({ email: data.session?.user.email ?? '', password })
      if (signIn.error) {
        setError('That password is not correct. Check it and try again.')
        return
      }
      await deleteAndSignOut()
    } catch (caught) {
      setError(errorMessage(caught))
    } finally {
      setIsBusy(false)
    }
  }

  const deleteAfterGoogle = async (): Promise<void> => {
    setIsBusy(true)
    setError(null)
    try {
      await deleteAndSignOut()
    } catch (caught) {
      const message = errorMessage(caught)
      setError(/password again/i.test(message) ? GOOGLE_CONFIRMATION_TOO_OLD : message)
      if (/password again/i.test(message)) {
        setConfirmation({ kind: 'google', isFresh: false })
      }
    } finally {
      setIsBusy(false)
    }
  }

  const confirmWithGoogle = async (): Promise<void> => {
    setIsBusy(true)
    setError(null)
    // Google sends the person back here signed in again; they open Delete account once more to finish.
    const { error: oauthError } = await getSupabaseClient().auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/`, queryParams: { prompt: 'select_account' } },
    })
    if (oauthError) {
      setError('Google sign-in did not start. Please try again.')
      setIsBusy(false)
    }
  }

  const close = (): void => {
    setIsOpen(false)
    setPassword('')
    setError(null)
    setConfirmation({ kind: 'checking' })
  }

  const keepButton = <Button variant="ghost" onClick={close}>Keep my account</Button>
  const errorLine = error !== null ? <p role="alert" className="text-sm text-[var(--color-danger-600)]">{error}</p> : null

  return (
    <Card className="space-y-3 p-4">
      <h2 className="font-semibold text-[var(--color-ink-900)]">Delete account</h2>
      <p className="text-sm text-[var(--color-ink-700)]">
        This permanently removes your sign-in, profile, saved addresses and vehicles. WashLink keeps a record of past bookings
        (price, status, date and vehicle type) and any rating you gave, without your name, location or vehicle details. Its audit log keeps your internal account ID. This can&apos;t be undone.
      </p>
      <p className="text-sm text-[var(--color-ink-700)]">
        If you uploaded washer verification photos, they are queued for permanent removal from file storage. This doesn&apos;t happen instantly: they stay in private storage until WashLink runs its removal job, which has no fixed date yet.
      </p>
      <p className="text-sm text-[var(--color-ink-700)]">
        You can&apos;t delete the account here if it has shop booking history or shop workforce records. Only WashLink can close these accounts.
      </p>
      {!isOpen ? (
        <Button variant="secondary" onClick={(): void => { setIsOpen(true) }}>Delete account</Button>
      ) : confirmation.kind === 'google' ? (
        <>
          <p className="text-sm text-[var(--color-ink-700)]">
            {confirmation.isFresh
              ? 'You confirmed with Google. You can delete your account now.'
              : 'You sign in with Google, so confirm it is you with Google. You come back here signed in; then open Delete account again within 5 minutes.'}
          </p>
          {errorLine}
          <div className="flex flex-wrap gap-2">
            {confirmation.isFresh ? (
              <Button variant="danger" isLoading={isBusy} onClick={(): void => void deleteAfterGoogle()}>Permanently delete my account</Button>
            ) : (
              <Button variant="secondary" isLoading={isBusy} onClick={(): void => void confirmWithGoogle()}>Confirm with Google</Button>
            )}
            {keepButton}
          </div>
        </>
      ) : (
        <>
          <Input label="Enter your password to confirm" type="password" autoComplete="current-password" value={password}
            onChange={(event): void => { setPassword(event.target.value) }} />
          {errorLine}
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" isLoading={isBusy} disabled={password === ''} onClick={(): void => void deleteWithPassword()}>Permanently delete my account</Button>
            {keepButton}
          </div>
        </>
      )}
    </Card>
  )
}
