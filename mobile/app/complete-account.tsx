import { useRouter } from 'expo-router'
import { useState, type ReactElement } from 'react'
import { accountSetupNameProblem, accountSetupPhoneProblem } from '@washlink/shared'
import { api, errorMessage } from '../src/lib/api'
import { useAuth } from '../src/lib/AuthProvider'
import { featureFlags } from '../src/lib/featureFlags'
import { RedirectReplacingHistory, replaceHistory } from '../src/lib/navigation'
import { Body, Button, Choice, Field, Notice, Screen, Title } from '../src/ui'

/**
 * Shown once to an account made with Google: Google gives a name and email, but no phone number or account type. The
 * database checks everything again (finish_account_setup), including that washer sign-up is open.
 */
export default function CompleteAccount(): ReactElement {
  const router = useRouter()
  const { session, fullName: googleName, isAccountSetupComplete, reloadProfile, signOut } = useAuth()
  const [role, setRole] = useState<'customer' | 'worker'>('customer')
  const [fullName, setFullName] = useState(googleName)
  const [phone, setPhone] = useState('')
  const [isBusy, setIsBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  if (session === null || isAccountSetupComplete) {
    return <RedirectReplacingHistory href="/" />
  }

  const finish = async (): Promise<void> => {
    if (isBusy) {
      return
    }
    const problem = accountSetupNameProblem(fullName) ?? accountSetupPhoneProblem(phone)
    if (problem !== null) {
      setError(problem)
      return
    }
    setIsBusy(true)
    setError(null)
    try {
      await api.completeAccountSetup({ role, fullName, phoneNumber: phone })
      reloadProfile()
      replaceHistory(router, '/')
    } catch (caught) {
      setError(errorMessage(caught))
      setIsBusy(false)
    }
  }

  return (
    <Screen>
      <Title>Finish setting up your account</Title>
      <Body>{`Signed in with Google as ${session.user.email ?? ''}. Add your phone number so your washer can reach you on the day. You only do this once.`}</Body>
      {featureFlags.isWasherSignUpEnabled ? (
        <>
          <Body>How will you use WashLink?</Body>
          <Choice label="Book car washes" isSelected={role === 'customer'} onPress={(): void => { setRole('customer') }} />
          <Choice label="Work as a washer" detail="WashLink reviews each washer before their first booking." isSelected={role === 'worker'} onPress={(): void => { setRole('worker') }} />
        </>
      ) : null}
      <Field label="Full name" value={fullName} onChangeText={setFullName} autoComplete="name" textContentType="name" />
      <Field label="Phone number" value={phone} onChangeText={setPhone} keyboardType="phone-pad" autoComplete="tel" textContentType="telephoneNumber" />
      <Notice tone="error" message={error} />
      <Button label="Finish and continue" isLoading={isBusy} onPress={(): void => void finish()} />
      <Button label="Sign out and use another account" variant="ghost" onPress={(): void => void signOut()} />
    </Screen>
  )
}
