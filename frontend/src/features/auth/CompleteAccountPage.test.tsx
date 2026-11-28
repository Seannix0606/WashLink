import type { ReactElement } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CompleteAccountPage } from './CompleteAccountPage'

const doubles = vi.hoisted(() => ({
  flags: { isB2bEnabled: false, isB2cEnabled: true, isWasherSignUpEnabled: false, isGoogleSignInEnabled: true },
  completeAccountSetup: vi.fn<(input: unknown) => Promise<void>>(),
  signOut: vi.fn<() => Promise<void>>(),
}))

vi.mock('../../application/featureFlags', () => ({ featureFlags: doubles.flags }))
vi.mock('../../presentation/auth/AuthenticatedUserContext', () => ({
  useAuthenticatedUser: (): unknown => ({
    authenticatedUser: {
      userIdentifier: 'u1', emailAddress: 'gina@gmail.com', role: 'customer', fullName: 'Gina Google', phoneNumber: '',
      isAccountSetupComplete: false, avatarUrl: 'https://lh3.googleusercontent.com/a/g', signInMethods: { hasPassword: false, hasGoogle: true },
    },
    completeAccountSetup: doubles.completeAccountSetup,
    signOut: doubles.signOut,
  }),
}))
// The map can't draw in jsdom: a stand-in places a home pin the way the real field does.
vi.mock('../b2c/customer/HomeLocationField', () => ({
  HomeLocationField: ({ onChange }: { onChange: (next: unknown) => void }): ReactElement => (
    <button type="button" onClick={(): void => { onChange({ address: '12 Sample Street, Makati City', latitude: 14.5995, longitude: 120.9842 }) }}>
      Pin test home
    </button>
  ),
}))

beforeEach(() => {
  vi.clearAllMocks()
  doubles.flags.isWasherSignUpEnabled = false
  doubles.completeAccountSetup.mockResolvedValue(undefined)
})

describe('finishing an account made with Google', () => {
  it('shows who is signed in and starts from the Google name', async () => {
    render(<CompleteAccountPage />)
    expect(screen.getByText('gina@gmail.com')).toBeInTheDocument()
    expect(screen.getByText('Signed in with Google')).toBeInTheDocument()
    expect(screen.getByLabelText(/Full name/)).toHaveValue('Gina Google')
    expect(await screen.findByRole('button', { name: 'Pin test home' })).toBeInTheDocument()
  })

  it('asks for a phone number and a home before sending anything', async () => {
    render(<CompleteAccountPage />)
    await userEvent.type(screen.getByLabelText(/Phone number/), '12')
    await userEvent.click(screen.getByRole('button', { name: 'Finish and continue' }))
    expect(await screen.findByText(/Enter a phone number washers can call/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toBeInTheDocument()
    expect(doubles.completeAccountSetup).not.toHaveBeenCalled()
  })

  it('finishes a customer account with name, phone and home', async () => {
    render(<CompleteAccountPage />)
    await userEvent.type(screen.getByLabelText(/Phone number/), ' 0917 123 4567 ')
    await userEvent.click(await screen.findByRole('button', { name: 'Pin test home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Finish and continue' }))
    await waitFor(() => { expect(doubles.completeAccountSetup).toHaveBeenCalledTimes(1) })
    expect(doubles.completeAccountSetup).toHaveBeenCalledWith({
      role: 'customer', fullName: 'Gina Google', phoneNumber: '0917 123 4567',
      homeLocation: { address: '12 Sample Street, Makati City', latitude: 14.5995, longitude: 120.9842 },
    })
  })

  it('offers no account type while only customers can sign up', () => {
    render(<CompleteAccountPage />)
    expect(screen.queryByText('Choose your account type')).toBeNull()
  })

  it('shows the database refusal word for word and lets the person try again', async () => {
    doubles.completeAccountSetup.mockRejectedValueOnce(new Error('Your account is already set up.'))
    render(<CompleteAccountPage />)
    await userEvent.type(screen.getByLabelText(/Phone number/), '0917 123 4567')
    await userEvent.click(await screen.findByRole('button', { name: 'Pin test home' }))
    await userEvent.click(screen.getByRole('button', { name: 'Finish and continue' }))
    expect(await screen.findByText('Your account is already set up.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Finish and continue' })).toBeEnabled()
  })

  it('lets someone who signed in with the wrong Google account sign out', async () => {
    render(<CompleteAccountPage />)
    await userEvent.click(screen.getByRole('button', { name: /Sign out and use another account/ }))
    expect(doubles.signOut).toHaveBeenCalledTimes(1)
  })
})
