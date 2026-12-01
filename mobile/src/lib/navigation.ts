import { useFocusEffect, useRouter, type Href } from 'expo-router'
import { useCallback } from 'react'
import { BackHandler } from 'react-native'

/**
 * How Back moves between the bottom tabs of the customer and washer areas: through the tabs in the order the person
 * opened them, so Back (the Android back button or edge swipe) returns to the screen they were really on.
 *
 * Without this the tabs use their default, 'firstRoute': Back from any tab jumps to the first tab (Home or Work), and on
 * the first tab Android closes the app, even when the person came there from another tab.
 */
export const roleTabsBackBehavior = 'fullHistory' as const

/** The part of Expo Router's router that replaceHistory uses. */
export interface HistoryRouter {
  readonly canDismiss: () => boolean
  readonly dismissAll: () => void
  readonly replace: (href: Href) => void
}

/**
 * Opens href in place of everything in the history, so Back cannot return to what came before. Used when someone signs in
 * or out: a signed-in screen must not have sign-in, sign-up or account setup behind it, and sign-in must not have the
 * signed-in screens behind it. Elsewhere, push and back keep the real history.
 */
export function replaceHistory(router: HistoryRouter, href: Href): void {
  if (router.canDismiss()) {
    router.dismissAll()
  }
  router.replace(href)
}

/** Like Expo Router's Redirect, but replaces the whole history (see replaceHistory). */
export function RedirectReplacingHistory({ href }: { readonly href: Href }): null {
  const router = useRouter()
  useFocusEffect(useCallback(() => { replaceHistory(router, href) }, [router, href]))
  return null
}

/**
 * Lets a screen handle the Android back button and edge swipe itself while it is focused, for steps inside one screen.
 * onBack returns true when it handled Back, or false to let the navigator go back as usual.
 */
export function useAndroidBack(onBack: () => boolean): void {
  useFocusEffect(useCallback(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', onBack)
    return (): void => { subscription.remove() }
  }, [onBack]))
}
