import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SOCIAL_SIGN_IN_MESSAGES } from '@washlink/shared'
import { SupabaseAuthRepository } from './SupabaseAuthRepository'
import { toAuthenticatedUser } from './authenticatedUserProfile'

const double = vi.hoisted(() => ({
  signInWithOAuth: vi.fn(),
  rpc: vi.fn(),
  updateUser: vi.fn(),
}))

vi.mock('../supabase/supabaseClient', () => ({
  isSupabaseConfigured: true,
  getSupabaseClient: (): unknown => ({
    auth: { signInWithOAuth: double.signInWithOAuth, updateUser: double.updateUser },
    rpc: double.rpc,
  }),
}))

const home = { address: '12 Sample Street, Makati City', latitude: 14.5995, longitude: 120.9842 }

beforeEach(() => {
  vi.clearAllMocks()
  double.signInWithOAuth.mockResolvedValue({ data: { url: 'https://accounts.google.com/...' }, error: null })
  double.rpc.mockResolvedValue({ data: null, error: null })
  double.updateUser.mockResolvedValue({ data: {}, error: null })
})

describe('Google sign-in through Supabase Auth', () => {
  it("uses Supabase's own Google provider, returns to the given address and lets people choose their Google account", async () => {
    await new SupabaseAuthRepository().signInWithGoogle('https://washlink.example/')
    expect(double.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: 'https://washlink.example/', queryParams: { prompt: 'select_account' } },
    })
  })

  it('explains a refusal from Supabase Auth in plain words', async () => {
    double.signInWithOAuth.mockResolvedValue({ data: {}, error: { code: 'provider_disabled', message: 'Unsupported provider: provider is not enabled' } })
    await expect(new SupabaseAuthRepository().signInWithGoogle('https://washlink.example/')).rejects.toThrow(SOCIAL_SIGN_IN_MESSAGES.notAvailable)
  })
})

describe('finishing an account made with Google', () => {
  it('asks the database to finish the account; the role is only a request it checks', async () => {
    await new SupabaseAuthRepository().completeAccountSetup({ role: 'worker', fullName: ' Wanda Washer ', phoneNumber: ' 0917 222 3333 ' })
    expect(double.rpc).toHaveBeenCalledWith('finish_account_setup', { p_role: 'worker', p_full_name: 'Wanda Washer', p_phone_number: '0917 222 3333' })
    expect(double.updateUser).not.toHaveBeenCalled()
  })

  it("keeps a customer's home like an email sign-up does, after the account is finished", async () => {
    await new SupabaseAuthRepository().completeAccountSetup({ role: 'customer', fullName: 'Gina', phoneNumber: '0917 123 4567', homeLocation: home })
    expect(double.updateUser).toHaveBeenCalledWith({ data: { home_address: home.address, home_latitude: home.latitude, home_longitude: home.longitude } })
    expect(double.rpc.mock.invocationCallOrder[0]).toBeLessThan(double.updateUser.mock.invocationCallOrder[0])
  })

  it('shows the database refusal and saves no home when the account cannot be finished', async () => {
    double.rpc.mockResolvedValue({ data: null, error: { code: '22023', message: 'Washer sign-up is closed right now. Choose another account type.' } })
    await expect(new SupabaseAuthRepository().completeAccountSetup({ role: 'customer', fullName: 'Gina', phoneNumber: '0917 123 4567', homeLocation: home }))
      .rejects.toThrow('Washer sign-up is closed right now. Choose another account type.')
    expect(double.updateUser).not.toHaveBeenCalled()
  })

  it('still counts as finished if only saving the home fails', async () => {
    double.updateUser.mockRejectedValue(new Error('offline'))
    await expect(new SupabaseAuthRepository().completeAccountSetup({ role: 'customer', fullName: 'Gina', phoneNumber: '0917 123 4567', homeLocation: home }))
      .resolves.toBeUndefined()
  })
})

describe('the signed-in person, from the profile row', () => {
  const row = { id: 'u1', role: 'customer' as const, full_name: 'Gina Google', phone_number: '', sign_up_completed_at: null, avatar_url: 'https://lh3.googleusercontent.com/a/g' }

  it('marks a Google account that has not finished setup, with its picture and sign-in method', () => {
    expect(toAuthenticatedUser(row, { email: 'gina@gmail.com', app_metadata: { provider: 'google', providers: ['google'] } })).toEqual({
      userIdentifier: 'u1', emailAddress: 'gina@gmail.com', role: 'customer', fullName: 'Gina Google', phoneNumber: '',
      isAccountSetupComplete: false, avatarUrl: 'https://lh3.googleusercontent.com/a/g', signInMethods: { hasPassword: false, hasGoogle: true },
    })
  })

  it('takes the role from the profile row, never from what the session says', () => {
    const user = { email: 'x@y.z', app_metadata: { providers: ['email', 'google'], role: 'super_admin' } }
    const mapped = toAuthenticatedUser({ ...row, sign_up_completed_at: '2026-11-28T00:00:00Z', avatar_url: null }, user)
    expect(mapped.role).toBe('customer')
    expect(mapped.isAccountSetupComplete).toBe(true)
    expect(mapped.signInMethods).toEqual({ hasPassword: true, hasGoogle: true })
  })

  it('copes with missing fields', () => {
    const mapped = toAuthenticatedUser({ ...row, full_name: null, phone_number: null }, null)
    expect(mapped.fullName).toBe('')
    expect(mapped.phoneNumber).toBe('')
    expect(mapped.emailAddress).toBe('')
  })
})
