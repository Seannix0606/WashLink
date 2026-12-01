/* eslint-disable react-refresh/only-export-components */
import type { ReactElement, ReactNode } from 'react'
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { AuthService } from '../../application/services/AuthService'
import { markActive } from '../../application/session/adminIdleSession'
import { isSignOutExpected, markSignOutExpected } from '../../application/session/expectedSignOut'
import { ProfileService } from '../../application/services/ProfileService'
import type { AuthenticatedUser } from '../../domain/models/AuthenticatedUser'
import type {
  AccountSetupInput,
  SignUpInput,
  SignUpOutcome,
} from '../../domain/repositories/AuthRepository'
import { applicationToast } from '../design/ui'
import type { UpdateProfileInput } from '../../domain/repositories/ProfileRepository'
import { browserPushEnvironment, stopBrowserPushBeforeSignOut } from '../../infrastructure/push/browserPush'
import { createBrowserPushApi } from '../../infrastructure/push/browserPushApi'
import { SupabaseAuthRepository } from '../../infrastructure/repositories/SupabaseAuthRepository'
import { SupabaseProfileRepository } from '../../infrastructure/repositories/SupabaseProfileRepository'

interface AuthenticatedUserContextValue {
  readonly authService: AuthService
  readonly profileService: ProfileService
  readonly authenticatedUser: AuthenticatedUser | null
  readonly isInitializingAuthState: boolean
  readonly isSignOutInProgress: boolean
  readonly isPasswordRecoveryInProgress: boolean
  signIn: (emailAddress: string, password: string) => Promise<void>
  /** Leaves the page for Google; the person comes back to returnToUrl (default: this site's home page). */
  signInWithGoogle: (returnToUrl?: string) => Promise<void>
  completeAccountSetup: (accountSetupInput: AccountSetupInput) => Promise<void>
  signUpCustomer: (signUpInput: SignUpInput) => Promise<SignUpOutcome>
  signUpOwner: (signUpInput: SignUpInput) => Promise<SignUpOutcome>
  signUpWorker: (signUpInput: SignUpInput) => Promise<SignUpOutcome>
  signOut: () => Promise<void>
  updateAuthenticatedUserProfile: (
    updateProfileInput: UpdateProfileInput,
  ) => Promise<AuthenticatedUser>
  completePasswordRecovery: (newPassword: string) => Promise<void>
  dismissPasswordRecovery: () => Promise<void>
}

const authenticatedUserContext = createContext<AuthenticatedUserContextValue | null>(null)

interface AuthenticatedUserProviderProps {
  readonly children: ReactNode
}

export function AuthenticatedUserProvider({
  children,
}: AuthenticatedUserProviderProps): ReactElement {
  const authService = useMemo(() => new AuthService(new SupabaseAuthRepository()), [])
  const profileService = useMemo(
    () => new ProfileService(new SupabaseProfileRepository()),
    [],
  )
  const [authenticatedUser, setAuthenticatedUser] = useState<AuthenticatedUser | null>(null)
  const [isInitializingAuthState, setIsInitializingAuthState] = useState<boolean>(true)
  const [isSignOutInProgress, setIsSignOutInProgress] = useState<boolean>(false)
  const [isPasswordRecoveryInProgress, setIsPasswordRecoveryInProgress] =
    useState<boolean>(false)
  // Tells an expired or revoked session apart from a sign-out the app asked for (see expectedSignOut).
  const hasSignedInUserRef = useRef<boolean>(false)

  useEffect(() => {
    let isMounted = true

    const loadCurrentSessionUser = async (): Promise<void> => {
      try {
        const currentSessionUser = await authService.getCurrentSessionUserWithProfile()
        if (isMounted) {
          hasSignedInUserRef.current = currentSessionUser !== null
          setAuthenticatedUser(currentSessionUser)
        }
      } catch (error) {
        console.error('Failed to initialize authenticated user state.', error)
      } finally {
        if (isMounted) {
          setIsInitializingAuthState(false)
        }
      }
    }

    void loadCurrentSessionUser()

    const authSubscription = authService.subscribeToAuthChanges(
      (authChangeEvent) => {
        if (authChangeEvent === 'PASSWORD_RECOVERY') {
          if (isMounted) {
            setIsPasswordRecoveryInProgress(true)
          }
          return
        }
        if (authChangeEvent === 'SIGNED_OUT' && hasSignedInUserRef.current && !isSignOutExpected()) {
          // supabase-js signs out by itself when the session can no longer be refreshed (expired, revoked or deleted).
          applicationToast.error('Your session has ended. Please sign in again.')
        }
        void loadCurrentSessionUser()
      },
    )

    return (): void => {
      isMounted = false
      authSubscription.unsubscribe()
    }
  }, [authService])

  const contextValue: AuthenticatedUserContextValue = {
    authService,
    profileService,
    authenticatedUser,
    isInitializingAuthState,
    isSignOutInProgress,
    isPasswordRecoveryInProgress,
    signIn: async (emailAddress: string, password: string): Promise<void> => {
      await authService.signIn(emailAddress, password)
      // A fresh sign-in starts the admin's 30-minute clock again (see AdminIdleSignOut).
      markActive()
      const refreshedUser = await authService.getCurrentSessionUserWithProfile()
      hasSignedInUserRef.current = refreshedUser !== null
      setAuthenticatedUser(refreshedUser)
    },
    signInWithGoogle: async (returnToUrl?: string): Promise<void> => {
      // A fresh sign-in starts the admin's 30-minute clock again when the person comes back (see AdminIdleSignOut).
      markActive()
      await authService.signInWithGoogle(returnToUrl ?? `${window.location.origin}/`)
    },
    completeAccountSetup: async (accountSetupInput: AccountSetupInput): Promise<void> => {
      await authService.completeAccountSetup(accountSetupInput)
      setAuthenticatedUser(await authService.getCurrentSessionUserWithProfile())
    },
    signUpCustomer: (signUpInput: SignUpInput): Promise<SignUpOutcome> =>
      authService.signUpCustomer(signUpInput),
    signUpOwner: (signUpInput: SignUpInput): Promise<SignUpOutcome> =>
      authService.signUpOwner(signUpInput),
    signUpWorker: (signUpInput: SignUpInput): Promise<SignUpOutcome> =>
      authService.signUpWorker(signUpInput),
    signOut: async (): Promise<void> => {
      setIsSignOutInProgress(true)
      markSignOutExpected()
      try {
        // While still signed in: so a shared computer stops getting this account's browser alerts.
        await stopBrowserPushBeforeSignOut(browserPushEnvironment(), createBrowserPushApi())
        await authService.signOut()
        hasSignedInUserRef.current = false
        setAuthenticatedUser(null)
      } finally {
        setIsSignOutInProgress(false)
      }
    },
    updateAuthenticatedUserProfile: async (
      updateProfileInput: UpdateProfileInput,
    ): Promise<AuthenticatedUser> => {
      if (!authenticatedUser) {
        throw new Error('Cannot update profile while signed out.')
      }
      const updatedAuthenticatedUser = await profileService.updateProfile(
        authenticatedUser.userIdentifier,
        updateProfileInput,
      )
      setAuthenticatedUser(updatedAuthenticatedUser)
      return updatedAuthenticatedUser
    },
    completePasswordRecovery: async (newPassword: string): Promise<void> => {
      await authService.completePasswordRecovery(newPassword)
      markSignOutExpected()
      await authService.signOut()
      setAuthenticatedUser(null)
      setIsPasswordRecoveryInProgress(false)
    },
    dismissPasswordRecovery: async (): Promise<void> => {
      markSignOutExpected()
      await authService.signOut()
      setAuthenticatedUser(null)
      setIsPasswordRecoveryInProgress(false)
    },
  }

  return (
    <authenticatedUserContext.Provider value={contextValue}>
      {children}
    </authenticatedUserContext.Provider>
  )
}

export function useAuthenticatedUser(): AuthenticatedUserContextValue {
  const contextValue = useContext(authenticatedUserContext)
  if (!contextValue) {
    throw new Error('useAuthenticatedUser must be used within AuthenticatedUserProvider')
  }
  return contextValue
}
