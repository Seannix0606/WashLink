import { createClient } from '@supabase/supabase-js'
import * as Linking from 'expo-linking'
import * as WebBrowser from 'expo-web-browser'
import { readSocialSignInRedirect, SOCIAL_SIGN_IN_MESSAGES, socialSignInErrorMessage } from '@washlink/shared'
import { supabase } from './api'

const url = process.env.EXPO_PUBLIC_SUPABASE_URL
const anonKey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY

export type GoogleSignInResult =
  | { readonly kind: 'signed_in' }
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'error'; readonly message: string }

/** Where Google (through Supabase Auth) sends the app back: washlink://auth-callback in a build (an exp:// address in Expo Go). */
export function googleSignInReturnAddress(): string {
  return Linking.createURL('auth-callback')
}

/**
 * Sign in with Google through Supabase Auth in the system browser, using the PKCE flow: the browser comes back to the app
 * with a one-time code, and only this app, which holds the matching secret, can turn it into a session. Another app that
 * registered the same washlink:// address could catch the code, but could not use it.
 *
 * The exchange runs on a separate short-lived client that keeps nothing on the device, and the resulting session is then
 * handed to the app's own client. The app's own client keeps its existing flow, so password reset and email confirmation
 * links, which open on the website, keep working.
 */
export async function signInWithGoogle(): Promise<GoogleSignInResult> {
  if (!url || !anonKey) {
    return { kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.notAvailable }
  }
  const redirectTo = googleSignInReturnAddress()
  const exchangeClient = createClient(url, anonKey, {
    auth: { flowType: 'pkce', persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'washlink-google-sign-in' },
  })
  try {
    const started = await exchangeClient.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo, skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
    })
    if (started.error || !started.data.url) {
      return { kind: 'error', message: socialSignInErrorMessage(null, started.error?.code ?? null, started.error?.message ?? null) }
    }
    const browser = await WebBrowser.openAuthSessionAsync(started.data.url, redirectTo)
    if (browser.type !== 'success') {
      // The person closed the browser or went back.
      return { kind: 'cancelled' }
    }
    const returned = readSocialSignInRedirect(browser.url)
    if (returned.kind === 'error') {
      return returned.isCancelled ? { kind: 'cancelled' } : { kind: 'error', message: returned.message }
    }
    if (returned.kind !== 'code') {
      return { kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.generic }
    }
    const exchanged = await exchangeClient.auth.exchangeCodeForSession(returned.code)
    if (exchanged.error || !exchanged.data.session) {
      return { kind: 'error', message: socialSignInErrorMessage(null, exchanged.error?.code ?? null, exchanged.error?.message ?? null) }
    }
    const { access_token: accessToken, refresh_token: refreshToken } = exchanged.data.session
    const stored = await supabase.auth.setSession({ access_token: accessToken, refresh_token: refreshToken })
    if (stored.error) {
      return { kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.server }
    }
    return { kind: 'signed_in' }
  } catch {
    return { kind: 'error', message: SOCIAL_SIGN_IN_MESSAGES.offline }
  }
}
