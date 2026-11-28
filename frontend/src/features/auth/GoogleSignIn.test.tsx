import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFeatureFlags, SOCIAL_SIGN_IN_MESSAGES } from '@washlink/shared'
import { AuthLandingPage } from './AuthLandingPage'

const doubles = vi.hoisted(() => ({
  flags: { isB2bEnabled: false, isB2cEnabled: true, isWasherSignUpEnabled: false, isGoogleSignInEnabled: true },
  signInWithGoogle: vi.fn<() => Promise<void>>(),
  toastError: vi.fn(),
}))

vi.mock('../../application/featureFlags', () => ({ featureFlags: doubles.flags }))
vi.mock('../../presentation/auth/AuthenticatedUserContext', () => ({
  useAuthenticatedUser: (): unknown => ({
    signIn: vi.fn(), signUpCustomer: vi.fn(), signUpOwner: vi.fn(), signUpWorker: vi.fn(),
    signInWithGoogle: doubles.signInWithGoogle,
    authService: { sendPasswordResetEmail: vi.fn() },
    authenticatedUser: null,
  }),
}))
vi.mock('../../presentation/design/ui', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applicationToast: { error: doubles.toastError, success: vi.fn() },
}))

beforeEach(() => {
  vi.clearAllMocks()
  doubles.flags.isGoogleSignInEnabled = true
  doubles.signInWithGoogle.mockImplementation(() => new Promise<void>(() => undefined))
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Continue with Google on the sign-in and sign-up screens', () => {
  it('reads the release flag as off unless it is exactly true', () => {
    expect(readFeatureFlags(() => undefined).isGoogleSignInEnabled).toBe(false)
    expect(readFeatureFlags((name) => (name === 'FEATURE_GOOGLE_SIGN_IN' ? 'yes' : undefined)).isGoogleSignInEnabled).toBe(false)
    expect(readFeatureFlags((name) => (name === 'FEATURE_GOOGLE_SIGN_IN' ? 'true' : undefined)).isGoogleSignInEnabled).toBe(true)
  })

  it('appears on both screens, and the sign-up screen says what comes next', async () => {
    render(<AuthLandingPage />)
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: 'Create account' }))
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeInTheDocument()
    expect(screen.getByText(/add your phone number and account type in the next step/)).toBeInTheDocument()
    // The email form stays.
    expect(screen.getByLabelText(/Email address/)).toBeInTheDocument()
  })

  it('is hidden while the flag is off, so nobody reaches a provider that is not set up', () => {
    doubles.flags.isGoogleSignInEnabled = false
    render(<AuthLandingPage />)
    expect(screen.queryByRole('button', { name: /Google/ })).toBeNull()
  })

  it('starts one Google sign-in however often it is clicked, and stays busy while leaving the page', async () => {
    const user = userEvent.setup()
    render(<AuthLandingPage />)
    const button = screen.getByRole('button', { name: 'Continue with Google' })
    await user.click(button)
    await user.click(button)
    await user.dblClick(screen.getByRole('button', { name: 'Opening Google…' }))
    expect(doubles.signInWithGoogle).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled()
  })

  it('explains a failure and lets the person try again', async () => {
    doubles.signInWithGoogle.mockRejectedValueOnce(new Error(SOCIAL_SIGN_IN_MESSAGES.notAvailable))
    render(<AuthLandingPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    await waitFor(() => { expect(doubles.toastError).toHaveBeenCalledWith(SOCIAL_SIGN_IN_MESSAGES.notAvailable) })
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
  })

  it('says so when offline instead of leaving for Google', async () => {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    render(<AuthLandingPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    expect(doubles.toastError).toHaveBeenCalledWith(SOCIAL_SIGN_IN_MESSAGES.offline)
    expect(doubles.signInWithGoogle).not.toHaveBeenCalled()
  })

  it('is usable again when the browser Back button restores the page from its cache', async () => {
    render(<AuthLandingPage />)
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    expect(screen.getByRole('button', { name: 'Opening Google…' })).toBeDisabled()
    const restored = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(restored, 'persisted', { value: true })
    window.dispatchEvent(restored)
    expect(await screen.findByRole('button', { name: 'Continue with Google' })).toBeEnabled()
  })
})
