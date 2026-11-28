import type { ReactElement, SyntheticEvent } from 'react'
import { lazy, Suspense } from 'react'
import type { HomeLocationDraft } from '@washlink/shared'
import { featureFlags } from '../../application/featureFlags'
import { Eye, EyeOff, House, Lock, Mail, Phone, User } from 'lucide-react'
import type { SignUpRole } from '../../domain/models/AuthenticatedUser'
import { Button, Card, IconButton, Input, Skeleton } from '../../presentation/design/ui'
import { GoogleSignInButton, SignInMethodDivider } from './GoogleSignInButton'
import { isRolePickerShown, RolePickerGrid } from './RolePickerGrid'
import { SignUpFeedbackNotice, type SignUpFeedback } from './SignUpFeedbackNotice'

/** "Continue with Google", shared by both forms. */
export interface GoogleSignInOption {
  readonly isRedirecting: boolean
  readonly onPress: () => void
}

/** Shown only when the release flag is on, which is only after Google is enabled in Supabase Auth. */
function GoogleSignInBlock({ googleSignIn, note }: { readonly googleSignIn: GoogleSignInOption; readonly note?: string }): ReactElement | null {
  if (!featureFlags.isGoogleSignInEnabled) {
    return null
  }
  return (
    <div className="space-y-3">
      <GoogleSignInButton isRedirecting={googleSignIn.isRedirecting} onPress={googleSignIn.onPress} />
      {note !== undefined ? <p className="text-center text-xs text-[var(--color-ink-500)]">{note}</p> : null}
      <SignInMethodDivider label="or use your email" />
    </div>
  )
}

// The map is only loaded when a customer signs up, so the sign-in page stays light.
const HomeLocationField = lazy(async () => ({ default: (await import('../b2c/customer/HomeLocationField')).HomeLocationField }))

interface SignInFormProps {
  readonly emailAddress: string
  readonly password: string
  readonly isPasswordVisible: boolean
  readonly isSubmitting: boolean
  readonly onEmailAddressChanged: (nextEmail: string) => void
  readonly onPasswordChanged: (nextPassword: string) => void
  readonly onTogglePasswordVisibility: () => void
  readonly onRequestSignUp: () => void
  readonly onForgotPassword: () => void
  readonly onSubmit: (event: SyntheticEvent<HTMLFormElement>) => Promise<void>
  readonly googleSignIn: GoogleSignInOption
}

export function SignInForm({
  emailAddress,
  password,
  isPasswordVisible,
  isSubmitting,
  onEmailAddressChanged,
  onPasswordChanged,
  onTogglePasswordVisibility,
  onRequestSignUp,
  onForgotPassword,
  onSubmit,
  googleSignIn,
}: SignInFormProps): ReactElement {
  return (
    <Card className="space-y-4 p-6 shadow-[var(--shadow-card-hover)] sm:p-7">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-[var(--color-ink-900)]">
          Welcome back
        </h1>
        <p className="text-sm text-[var(--color-ink-500)]">
          {featureFlags.isB2bEnabled ? 'Sign in to book a wash or manage your shop.' : 'Sign in to book a wash or manage your work.'}
        </p>
      </header>

      <GoogleSignInBlock googleSignIn={googleSignIn} />

      <form
        className="space-y-4"
        onSubmit={(event) => {
          void onSubmit(event)
        }}
      >
        <Input
          name="emailAddress"
          type="email"
          autoComplete="email"
          label="Email address"
          placeholder="you@example.com"
          required
          value={emailAddress}
          onChange={(event): void => {
            onEmailAddressChanged(event.target.value)
          }}
          leadingIcon={<Mail className="h-4 w-4" />}
        />

        <Input
          name="password"
          type={isPasswordVisible ? 'text' : 'password'}
          autoComplete="current-password"
          label="Password"
          placeholder="Enter your password"
          required
          minLength={6}
          value={password}
          onChange={(event): void => {
            onPasswordChanged(event.target.value)
          }}
          leadingIcon={<Lock className="h-4 w-4" />}
          trailingAccessory={
            <button
              type="button"
              aria-label={
                isPasswordVisible ? 'Hide password' : 'Show password'
              }
              onClick={(): void => {
                onTogglePasswordVisibility()
              }}
              className="text-[var(--color-ink-500)] hover:text-[var(--color-ink-900)]"
            >
              {isPasswordVisible ? (
                <EyeOff className="h-4 w-4" />
              ) : (
                <Eye className="h-4 w-4" />
              )}
            </button>
          }
        />

        <div className="flex justify-end">
          <button
            type="button"
            onClick={(): void => {
              onForgotPassword()
            }}
            className="text-xs font-semibold text-[var(--color-brand-700)] hover:text-[var(--color-brand-800)]"
          >
            Forgot password?
          </button>
        </div>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          isFullWidth
          isLoading={isSubmitting}
        >
          Sign in
        </Button>
      </form>

      <p className="text-center text-sm text-[var(--color-ink-500)]">
        New to WashLink?{' '}
        <button
          type="button"
          onClick={(): void => {
            onRequestSignUp()
          }}
          className="font-semibold text-[var(--color-brand-700)] hover:text-[var(--color-brand-800)]"
        >
          Create an account
        </button>
      </p>
    </Card>
  )
}

interface SignUpFormProps {
  readonly fullName: string
  readonly phoneNumber: string
  readonly emailAddress: string
  readonly password: string
  readonly isPasswordVisible: boolean
  readonly isSubmitting: boolean
  readonly selectedRole: SignUpRole
  readonly signUpFeedback: SignUpFeedback | null
  readonly homeLocation: HomeLocationDraft
  readonly homeLocationError: string | null
  readonly onHomeLocationChanged: (nextHomeLocation: HomeLocationDraft) => void
  readonly onFullNameChanged: (nextFullName: string) => void
  readonly onPhoneNumberChanged: (nextPhoneNumber: string) => void
  readonly onEmailAddressChanged: (nextEmail: string) => void
  readonly onPasswordChanged: (nextPassword: string) => void
  readonly onTogglePasswordVisibility: () => void
  readonly onRequestSignIn: () => void
  readonly onRequestPasswordReset: () => void
  readonly onSubmit: (event: SyntheticEvent<HTMLFormElement>) => Promise<void>
  readonly onSelectedRoleChanged: (nextRole: SignUpRole) => void
  readonly googleSignIn: GoogleSignInOption
}

export function SignUpForm({
  fullName,
  phoneNumber,
  emailAddress,
  password,
  isPasswordVisible,
  isSubmitting,
  selectedRole,
  signUpFeedback,
  homeLocation,
  homeLocationError,
  onHomeLocationChanged,
  onFullNameChanged,
  onPhoneNumberChanged,
  onEmailAddressChanged,
  onPasswordChanged,
  onTogglePasswordVisibility,
  onRequestSignIn,
  onRequestPasswordReset,
  onSubmit,
  onSelectedRoleChanged,
  googleSignIn,
}: SignUpFormProps): ReactElement {
  return (
    <Card className="space-y-4 p-6 shadow-[var(--shadow-card-hover)] sm:p-7">
      <header className="space-y-1">
        <h1 className="text-2xl font-bold text-[var(--color-ink-900)]">
          Create your account
        </h1>
        <p className="text-sm text-[var(--color-ink-500)]">
          {isRolePickerShown
            ? 'Book a wash, list your car wash shop, or find car wash work.'
            : 'Book a professional car wash near you.'}
        </p>
      </header>

      <GoogleSignInBlock
        googleSignIn={googleSignIn}
        note="With Google, you add your phone number and account type in the next step."
      />

      {isRolePickerShown ? (
        <RolePickerGrid
          selectedRole={selectedRole}
          onRoleSelected={onSelectedRoleChanged}
        />
      ) : null}

      {signUpFeedback !== null ? (
        <SignUpFeedbackNotice
          signUpFeedback={signUpFeedback}
          onRequestSignIn={onRequestSignIn}
          onRequestPasswordReset={onRequestPasswordReset}
        />
      ) : null}

      <form
        className="space-y-4"
        onSubmit={(event) => {
          void onSubmit(event)
        }}
      >
        <Input
          name="fullName"
          label="Full name"
          placeholder="Juan Dela Cruz"
          required
          value={fullName}
          onChange={(event): void => {
            onFullNameChanged(event.target.value)
          }}
          leadingIcon={<User className="h-4 w-4" />}
        />

        <Input
          name="phoneNumber"
          type="tel"
          label="Phone number"
          placeholder="09XX XXX XXXX"
          required
          value={phoneNumber}
          onChange={(event): void => {
            onPhoneNumberChanged(event.target.value)
          }}
          leadingIcon={<Phone className="h-4 w-4" />}
        />

        <Input
          name="emailAddress"
          type="email"
          autoComplete="email"
          label="Email address"
          placeholder="you@example.com"
          required
          value={emailAddress}
          onChange={(event): void => {
            onEmailAddressChanged(event.target.value)
          }}
          leadingIcon={<Mail className="h-4 w-4" />}
        />

        <Input
          name="password"
          type={isPasswordVisible ? 'text' : 'password'}
          autoComplete="new-password"
          label="Password"
          placeholder="At least 8 characters"
          required
          minLength={8}
          value={password}
          onChange={(event): void => {
            onPasswordChanged(event.target.value)
          }}
          leadingIcon={<Lock className="h-4 w-4" />}
          helperText="At least 8 characters, the same as in the WashLink app."
          trailingAccessory={
            <IconButton
              size="sm"
              accessibleLabel={
                isPasswordVisible ? 'Hide password' : 'Show password'
              }
              onClick={(): void => {
                onTogglePasswordVisibility()
              }}
              icon={
                isPasswordVisible ? (
                  <EyeOff className="h-4 w-4" />
                ) : (
                  <Eye className="h-4 w-4" />
                )
              }
              className="border-0 bg-transparent hover:bg-[var(--color-surface-muted)]"
            />
          }
        />

        {selectedRole === 'customer' ? (
          <fieldset className="min-w-0 space-y-3 rounded-[var(--radius-control)] border border-[var(--color-card-border)] p-4">
            <legend className="flex items-center gap-2 px-1 text-sm font-semibold text-[var(--color-ink-900)]">
              <House className="h-4 w-4" aria-hidden="true" /> Your home location
            </legend>
            <p className="text-sm text-[var(--color-ink-500)]">
              Where do you usually want your car washed? We use it to show washers who serve your area. You can still choose another place for any booking.
            </p>
            <Suspense fallback={<Skeleton heightClassName="h-56" />}>
              <HomeLocationField value={homeLocation} onChange={onHomeLocationChanged} addressLabel="Home address" />
            </Suspense>
            {homeLocationError !== null ? (
              <p role="alert" className="text-sm text-[var(--color-danger-600)]">{homeLocationError}</p>
            ) : null}
          </fieldset>
        ) : null}

        <Button
          type="submit"
          variant="primary"
          size="lg"
          isFullWidth
          isLoading={isSubmitting}
        >
          Create account
        </Button>
      </form>

      <p className="text-center text-sm text-[var(--color-ink-500)]">
        Already have an account?{' '}
        <button
          type="button"
          onClick={(): void => {
            onRequestSignIn()
          }}
          className="font-semibold text-[var(--color-brand-700)] hover:text-[var(--color-brand-800)]"
        >
          Sign in
        </button>
      </p>
    </Card>
  )
}
