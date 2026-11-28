import { lazy, Suspense, useState, type ReactElement, type SyntheticEvent } from 'react'
import { House, Phone, User } from 'lucide-react'
import {
  accountSetupNameProblem,
  accountSetupPhoneProblem,
  completeHomeLocation,
  emptyHomeLocationDraft,
  homeLocationProblem,
  type HomeLocationDraft,
} from '@washlink/shared'
import type { SignUpRole } from '../../domain/models/AuthenticatedUser'
import { useAuthenticatedUser } from '../../presentation/auth/AuthenticatedUserContext'
import { Avatar, Button, Card, Input, Skeleton } from '../../presentation/design/ui'
import { GoogleLogo } from './GoogleSignInButton'
import { isRolePickerShown, RolePickerGrid } from './RolePickerGrid'

const HomeLocationField = lazy(async () => ({ default: (await import('../b2c/customer/HomeLocationField')).HomeLocationField }))

type Problems = Readonly<Partial<Record<'fullName' | 'phoneNumber' | 'homeLocation', string>>>

/**
 * Shown once to an account made with Google: Google gives a name, email and picture, but no phone number or account type.
 * The database checks everything again (finish_account_setup), so this form only helps people get it right first time.
 */
export function CompleteAccountPage(): ReactElement | null {
  const { authenticatedUser, completeAccountSetup, signOut } = useAuthenticatedUser()
  const [fullName, setFullName] = useState<string>(authenticatedUser?.fullName ?? '')
  const [phoneNumber, setPhoneNumber] = useState<string>('')
  const [role, setRole] = useState<SignUpRole>('customer')
  const [homeLocation, setHomeLocation] = useState<HomeLocationDraft>(emptyHomeLocationDraft)
  const [problems, setProblems] = useState<Problems>({})
  const [serverError, setServerError] = useState<string | null>(null)
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)

  if (authenticatedUser === null) {
    return null
  }

  const submit = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (isSubmitting) {
      return
    }
    const nameProblem = accountSetupNameProblem(fullName)
    const phoneProblem = accountSetupPhoneProblem(phoneNumber)
    const homeProblem = role === 'customer' ? homeLocationProblem(homeLocation) : null
    const nextProblems: Problems = {
      ...(nameProblem !== null ? { fullName: nameProblem } : {}),
      ...(phoneProblem !== null ? { phoneNumber: phoneProblem } : {}),
      ...(homeProblem !== null ? { homeLocation: homeProblem } : {}),
    }
    setProblems(nextProblems)
    setServerError(null)
    if (Object.keys(nextProblems).length > 0) {
      return
    }
    setIsSubmitting(true)
    try {
      const completedHome = role === 'customer' ? completeHomeLocation(homeLocation) : null
      await completeAccountSetup({
        role,
        fullName: fullName.trim(),
        phoneNumber: phoneNumber.trim(),
        ...(completedHome !== null ? { homeLocation: completedHome } : {}),
      })
      // The provider now has a finished account and the app moves on to the right dashboard.
    } catch (caught) {
      setServerError(caught instanceof Error ? caught.message : 'We could not finish setting up your account. Please try again.')
      setIsSubmitting(false)
    }
  }

  return (
    <main className="wl-auth-backdrop flex min-h-[100dvh] items-start justify-center bg-[var(--color-surface-sunken)] px-4 pb-10 pt-8 sm:px-6 lg:items-center">
      <Card className="w-full max-w-[28rem] space-y-5 p-6 shadow-[var(--shadow-card-hover)] sm:p-7">
        <header className="space-y-3">
          <div className="flex items-center gap-3">
            <Avatar fullName={fullName.trim() || authenticatedUser.emailAddress} {...(authenticatedUser.avatarUrl !== null ? { imageUrl: authenticatedUser.avatarUrl } : {})} size="lg" />
            <div className="min-w-0">
              <p className="flex items-center gap-1.5 text-xs font-medium text-[var(--color-ink-500)]">
                <GoogleLogo /> Signed in with Google
              </p>
              <p className="truncate text-sm font-semibold text-[var(--color-ink-900)]">{authenticatedUser.emailAddress}</p>
            </div>
          </div>
          <h1 className="text-2xl font-bold text-[var(--color-ink-900)]">Finish setting up your account</h1>
          <p className="text-sm text-[var(--color-ink-500)]">
            Add your phone number so your washer can reach you on the day. You only do this once.
          </p>
        </header>

        <form className="space-y-4" noValidate onSubmit={(event): void => { void submit(event) }}>
          <Input
            name="fullName"
            label="Full name"
            autoComplete="name"
            required
            value={fullName}
            onChange={(event): void => { setFullName(event.target.value) }}
            leadingIcon={<User className="h-4 w-4" />}
            {...(problems.fullName !== undefined ? { errorText: problems.fullName } : {})}
          />
          <Input
            name="phoneNumber"
            type="tel"
            label="Phone number"
            placeholder="09XX XXX XXXX"
            autoComplete="tel"
            required
            value={phoneNumber}
            onChange={(event): void => { setPhoneNumber(event.target.value) }}
            leadingIcon={<Phone className="h-4 w-4" />}
            {...(problems.phoneNumber !== undefined ? { errorText: problems.phoneNumber } : {})}
          />

          {isRolePickerShown ? <RolePickerGrid selectedRole={role} onRoleSelected={setRole} /> : null}

          {role === 'customer' ? (
            <fieldset className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-[var(--color-card-border)] p-4">
              <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-[var(--color-ink-900)]">
                <House className="h-4 w-4" aria-hidden="true" /> Your home location
              </legend>
              <p className="text-sm text-[var(--color-ink-500)]">
                Where do you usually want your car washed? You can still choose another place for any booking.
              </p>
              <Suspense fallback={<Skeleton heightClassName="h-56" />}>
                <HomeLocationField
                  value={homeLocation}
                  onChange={(next): void => {
                    setHomeLocation(next)
                    setProblems((current) => ({ ...current, homeLocation: undefined }))
                  }}
                  addressLabel="Home address"
                />
              </Suspense>
              {problems.homeLocation !== undefined ? (
                <p role="alert" className="text-sm text-[var(--color-danger-600)]">{problems.homeLocation}</p>
              ) : null}
            </fieldset>
          ) : null}

          {serverError !== null ? (
            <p role="alert" className="rounded-[var(--radius-control)] bg-[var(--color-danger-50)] p-3 text-sm text-[var(--color-danger-600)]">{serverError}</p>
          ) : null}

          <Button type="submit" variant="primary" size="lg" isFullWidth isLoading={isSubmitting}>
            Finish and continue
          </Button>
        </form>

        <p className="text-center text-sm text-[var(--color-ink-500)]">
          Not you?{' '}
          <button
            type="button"
            onClick={(): void => { void signOut() }}
            className="font-semibold text-[var(--color-brand-700)] hover:text-[var(--color-brand-800)]"
          >
            Sign out and use another account
          </button>
        </p>
      </Card>
    </main>
  )
}
