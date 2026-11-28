import { signInMethodsFrom } from '@washlink/shared'
import type { User } from '@supabase/supabase-js'
import type { ApplicationUserRole, AuthenticatedUser } from '../../domain/models/AuthenticatedUser'

/** The profile columns the app reads for the signed-in person. role always comes from here, never from user metadata (S5). */
export const authenticatedUserProfileColumns = 'id, role, full_name, phone_number, sign_up_completed_at, avatar_url'

export interface AuthenticatedUserProfileRow {
  readonly id: string
  readonly role: ApplicationUserRole
  readonly full_name: string | null
  readonly phone_number: string | null
  readonly sign_up_completed_at: string | null
  readonly avatar_url: string | null
}

export function toAuthenticatedUser(
  profileRow: AuthenticatedUserProfileRow,
  user: Pick<User, 'email' | 'app_metadata'> | null | undefined,
): AuthenticatedUser {
  const appMetadata: unknown = user?.app_metadata
  const providers: unknown = typeof appMetadata === 'object' && appMetadata !== null
    ? (appMetadata as { readonly providers?: unknown }).providers
    : undefined
  return {
    userIdentifier: profileRow.id,
    emailAddress: user?.email ?? '',
    role: profileRow.role,
    fullName: profileRow.full_name ?? '',
    phoneNumber: profileRow.phone_number ?? '',
    isAccountSetupComplete: profileRow.sign_up_completed_at !== null,
    avatarUrl: profileRow.avatar_url,
    signInMethods: signInMethodsFrom(Array.isArray(providers) ? providers : undefined),
  }
}
