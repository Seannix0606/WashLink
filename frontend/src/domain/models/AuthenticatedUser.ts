import type { SignInMethods } from '@washlink/shared'

export type ApplicationUserRole =
  | 'customer'
  | 'owner'
  | 'worker'
  | 'super_admin'

/** Roles a person can choose at sign-up (D-8 whitelist). super_admin is never self-selected. */
export type SignUpRole = Exclude<ApplicationUserRole, 'super_admin'>

export interface AuthenticatedUser {
  readonly userIdentifier: string
  readonly emailAddress: string
  readonly role: ApplicationUserRole
  readonly fullName: string
  readonly phoneNumber: string
  /**
   * False only for an account made with Google that has not finished its details yet (phone number and account type).
   * Every email sign-up and every account that existed before Google sign-in counts as finished.
   */
  readonly isAccountSetupComplete: boolean
  /** The Google profile picture, when the account was made with Google. */
  readonly avatarUrl: string | null
  /** Whether the person can sign in with a password, with Google, or both. */
  readonly signInMethods: SignInMethods
}
