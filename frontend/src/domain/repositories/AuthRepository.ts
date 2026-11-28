import type { HomeLocation } from '@washlink/shared'
import type { AuthChangeEvent, Session } from '@supabase/supabase-js'
import type {
  AuthenticatedUser,
  SignUpRole,
} from '../models/AuthenticatedUser'

export interface SignUpInput {
  readonly emailAddress: string
  readonly password: string
  readonly fullName: string
  readonly phoneNumber: string
  /** Customers only: where they usually want their car washed. Saved as their Home address on first sign-in. */
  readonly homeLocation?: HomeLocation
}

/** 'confirmation_required' when the project requires email confirmation (no session yet). */
export type SignUpOutcome = 'can_sign_in' | 'confirmation_required'

export interface ChangePasswordInput {
  readonly currentPassword: string
  readonly newPassword: string
}

export interface SendPasswordResetEmailInput {
  readonly emailAddress: string
  readonly redirectToUrl: string
}

/** What an account made with Google adds once: Google gives a name and email, but no phone number or account type. */
export interface AccountSetupInput {
  readonly role: SignUpRole
  readonly fullName: string
  readonly phoneNumber: string
  /** Customers only: saved as their Home address, the same way as a home chosen at email sign-up. */
  readonly homeLocation?: HomeLocation
}

export interface AuthRepository {
  /** Throws DuplicateAccountError when the email already has an account. */
  signUp(signUpInput: SignUpInput, role: SignUpRole): Promise<SignUpOutcome>
  signIn(emailAddress: string, password: string): Promise<void>
  /** Sends the browser to Google through Supabase Auth; it comes back to redirectToUrl signed in, or with an error. */
  signInWithGoogle(redirectToUrl: string): Promise<void>
  completeAccountSetup(accountSetupInput: AccountSetupInput): Promise<void>
  signOut(): Promise<void>
  getCurrentSessionUserWithProfile(): Promise<AuthenticatedUser | null>
  changePassword(changePasswordInput: ChangePasswordInput): Promise<void>
  sendPasswordResetEmail(
    sendPasswordResetEmailInput: SendPasswordResetEmailInput,
  ): Promise<void>
  completePasswordRecovery(newPassword: string): Promise<void>
  subscribeToAuthChanges(
    onAuthStateChanged: (
      authChangeEvent: AuthChangeEvent,
      session: Session | null,
    ) => void,
  ): { unsubscribe: () => void }
}
