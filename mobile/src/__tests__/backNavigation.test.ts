// Back navigation: the Android back button and edge swipe. These tests drive Expo Router's own tab and stack routers, the
// same ones the app runs, so they check what Back really does with the app's screens.
import type { Href } from 'expo-router'
import {
  CommonActions,
  StackActions,
  StackRouter,
  TabActions,
  TabRouter,
  isActionHandled,
  type NavigationAction,
  type NavigationState,
  type Router,
} from 'expo-router/react-navigation'
import { replaceHistory, roleTabsBackBehavior, type HistoryRouter } from '../lib/navigation'

// The tabs in app/customer/_layout.tsx and app/worker/_layout.tsx, and the screens of the root Stack in app/_layout.tsx.
const customerTabs = ['index', 'bookings', 'saved', 'account']
const workerTabs = ['index', 'history', 'setup', 'account']
const rootScreens = ['index', 'sign-in', 'sign-up', 'complete-account', 'auth-callback', 'use-website', 'book', 'customer', 'worker']

interface Navigator {
  readonly apply: (action: NavigationAction) => void
  /** What Android Back does: the navigator goes back if it can, and otherwise Android closes the app. */
  readonly pressBack: () => string
  readonly current: () => string
  readonly screens: () => readonly string[]
}

function startNavigator<State extends NavigationState>(
  router: Router<State, NavigationAction>, routeNames: readonly string[], firstScreen: string,
): Navigator {
  const options = { routeNames: [...routeNames], routeGetIdList: {} }
  // The shape Expo Router gives a navigator when it first renders.
  let state = {
    stale: false, key: 'navigator:root', routeKeySeq: 1, index: 0, routeNames: [...routeNames],
    routes: [{ key: `${firstScreen}:0`, name: firstScreen }],
  } as unknown as State
  const handle = (action: NavigationAction): boolean => {
    const result = router.getStateForAction(state, action, options)
    if (!isActionHandled(result)) {
      return false
    }
    state = result.state
    return true
  }
  const current = (): string => state.routes[state.index]?.name ?? 'nothing'
  return {
    apply: (action): void => {
      if (!handle(action)) {
        throw new Error(`${action.type} was not handled`)
      }
    },
    pressBack: (): string => (handle(CommonActions.goBack()) ? current() : 'app closed'),
    current,
    screens: (): readonly string[] => state.routes.map((route) => route.name),
  }
}

function roleTabs(tabs: readonly string[], backBehavior: Parameters<typeof TabRouter>[0]['backBehavior'] = roleTabsBackBehavior): Navigator {
  return startNavigator(TabRouter({ backBehavior }) as Router<NavigationState, NavigationAction>, tabs, 'index')
}

describe('Back between the bottom tabs', () => {
  it('goes back through the customer tabs in the order they were opened', () => {
    const tabs = roleTabs(customerTabs)
    tabs.apply(TabActions.jumpTo('bookings'))
    tabs.apply(TabActions.jumpTo('saved'))
    tabs.apply(TabActions.jumpTo('index'))
    expect(tabs.pressBack()).toBe('saved')
    expect(tabs.pressBack()).toBe('bookings')
    expect(tabs.pressBack()).toBe('index')
    expect(tabs.pressBack()).toBe('app closed')
  })

  it('closes the app from Home only when nothing was opened before it', () => {
    expect(roleTabs(customerTabs).pressBack()).toBe('app closed')
  })

  it('takes a washer back to the tab they came from, including after Set up profile', () => {
    const tabs = roleTabs(workerTabs)
    // Set up profile on the Work tab calls router.push('/worker/setup'), which reaches the tabs as a push.
    tabs.apply(StackActions.push('setup'))
    tabs.apply(TabActions.jumpTo('history'))
    expect(tabs.pressBack()).toBe('setup')
    expect(tabs.pressBack()).toBe('index')
    expect(tabs.pressBack()).toBe('app closed')
  })

  it('does not add a step when the open tab is tapped again', () => {
    const tabs = roleTabs(customerTabs)
    tabs.apply(TabActions.jumpTo('account'))
    tabs.apply(TabActions.jumpTo('account'))
    expect(tabs.pressBack()).toBe('index')
    expect(tabs.pressBack()).toBe('app closed')
  })

  it('shows what the default tab behaviour did: Back jumped to Home, and from Home closed the app', () => {
    const tabs = roleTabs(customerTabs, 'firstRoute')
    tabs.apply(TabActions.jumpTo('bookings'))
    tabs.apply(TabActions.jumpTo('saved'))
    expect(tabs.pressBack()).toBe('index')
    tabs.apply(TabActions.jumpTo('bookings'))
    tabs.apply(TabActions.jumpTo('index'))
    expect(tabs.pressBack()).toBe('app closed')
  })
})

// The root Stack, with the router calls replaceHistory makes turned into the actions Expo Router dispatches for them:
// dismissAll is POP_TO_TOP and replace is REPLACE on the root Stack, since every screen it opens here is a root screen.
function rootStack(firstScreen: string): Navigator & { readonly router: HistoryRouter } {
  const stack = startNavigator(StackRouter({}) as Router<NavigationState, NavigationAction>, rootScreens, firstScreen)
  const screenFor = (href: Href): string => (href === '/' ? 'index' : String(href).replace(/^\//, '').split('/')[0] ?? '')
  return {
    ...stack,
    router: {
      canDismiss: (): boolean => stack.screens().length > 1,
      dismissAll: (): void => { stack.apply(StackActions.popToTop()) },
      replace: (href): void => { stack.apply(StackActions.replace(screenFor(href))) },
    },
  }
}

describe('Signing in or out replaces the history', () => {
  it('leaves nothing behind home after creating an account from sign-up, so Back closes the app', () => {
    const stack = rootStack('sign-in')
    stack.apply(StackActions.push('sign-up'))
    replaceHistory(stack.router, '/')
    expect(stack.screens()).toEqual(['index'])
    // app/index.tsx then sends a customer to their home with a plain Redirect.
    stack.router.replace('/customer')
    expect(stack.screens()).toEqual(['customer'])
    expect(stack.pressBack()).toBe('app closed')
  })

  it('shows what a plain replace did: sign-in stayed behind home', () => {
    const stack = rootStack('sign-in')
    stack.apply(StackActions.push('sign-up'))
    stack.router.replace('/')
    stack.router.replace('/customer')
    expect(stack.screens()).toEqual(['sign-in', 'customer'])
    expect(stack.pressBack()).toBe('sign-in')
  })

  it('takes the signed-in screens out of the history when someone signs out', () => {
    // A notification can open home over another screen; signing out from there must not leave either behind sign-in.
    const stack = rootStack('customer')
    stack.apply(StackActions.push('index'))
    replaceHistory(stack.router, '/sign-in')
    expect(stack.screens()).toEqual(['sign-in'])
    expect(stack.pressBack()).toBe('app closed')
  })

  it('only replaces the screen when nothing is behind it', () => {
    const calls: string[] = []
    replaceHistory({
      canDismiss: (): boolean => false,
      dismissAll: (): void => { calls.push('dismissAll') },
      replace: (href): void => { calls.push(`replace ${String(href)}`) },
    }, '/')
    expect(calls).toEqual(['replace /'])
  })

  it('still lets Back leave a pushed screen such as the booking wizard', () => {
    const stack = rootStack('customer')
    stack.apply(StackActions.push('book'))
    expect(stack.pressBack()).toBe('customer')
    expect(stack.pressBack()).toBe('app closed')
  })
})
