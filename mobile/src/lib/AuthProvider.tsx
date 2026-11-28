import type { Session } from '@supabase/supabase-js'
import { signInMethodsFrom, type SignInMethods } from '@washlink/shared'
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactElement, type ReactNode } from 'react'
import { supabase } from './api'
import { unregisterPush } from '../push/pushNotifications'

export type AccountRole = 'customer' | 'worker' | 'owner' | 'super_admin'

interface AuthValue {
  readonly isLoading: boolean
  readonly session: Session | null
  readonly role: AccountRole | null
  readonly fullName: string
  /** False only for an account made with Google that has not added its phone number and account type yet. */
  readonly isAccountSetupComplete: boolean
  readonly signInMethods: SignInMethods
  readonly profileError: boolean
  readonly reloadProfile: () => void
  readonly signOut: () => Promise<void>
}

const AuthContext = createContext<AuthValue | null>(null)

export function AuthProvider({ children }: { readonly children: ReactNode }): ReactElement {
  const [session, setSession] = useState<Session | null>(null)
  const [isSessionLoading, setIsSessionLoading] = useState(true)
  const [role, setRole] = useState<AccountRole | null>(null)
  const [fullName, setFullName] = useState('')
  const [isAccountSetupComplete, setIsAccountSetupComplete] = useState(true)
  const [profileError, setProfileError] = useState(false)
  const [reloadCount, setReloadCount] = useState(0)
  const userId = session?.user.id ?? null

  useEffect(() => {
    void supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setIsSessionLoading(false)
    })
    const { data } = supabase.auth.onAuthStateChange((_event, next) => { setSession(next) })
    return (): void => { data.subscription.unsubscribe() }
  }, [])

  // The role always comes from the database, never from what the app was told at sign-up.
  useEffect(() => {
    if (userId === null) {
      setRole(null)
      setFullName('')
      setIsAccountSetupComplete(true)
      return
    }
    let isCurrent = true
    setProfileError(false)
    void supabase.from('profiles').select('role, full_name, sign_up_completed_at').eq('id', userId).maybeSingle().then(({ data, error }) => {
      if (!isCurrent) {
        return
      }
      if (error || !data) {
        setProfileError(true)
        return
      }
      setRole(data.role as AccountRole)
      setFullName(String(data.full_name ?? ''))
      setIsAccountSetupComplete(data.sign_up_completed_at !== null)
    })
    return (): void => { isCurrent = false }
  }, [userId, reloadCount])

  const signOut = useCallback(async (): Promise<void> => {
    await unregisterPush()
    await supabase.auth.signOut()
  }, [])

  const providers: unknown = (session?.user.app_metadata as { readonly providers?: unknown } | undefined)?.providers
  const signInMethods = useMemo(() => signInMethodsFrom(Array.isArray(providers) ? providers : undefined), [providers])

  const value = useMemo<AuthValue>(() => ({
    isLoading: isSessionLoading || (userId !== null && role === null && !profileError),
    session, role, fullName, isAccountSetupComplete, signInMethods, profileError, signOut,
    reloadProfile: (): void => { setReloadCount((count) => count + 1) },
  }), [isSessionLoading, userId, role, profileError, session, fullName, isAccountSetupComplete, signInMethods, signOut])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const value = useContext(AuthContext)
  if (value === null) {
    throw new Error('useAuth needs AuthProvider')
  }
  return value
}

export function useUserId(): string {
  return useAuth().session?.user.id ?? ''
}
