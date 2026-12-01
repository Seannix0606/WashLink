// Browser alerts (Web Push) for the signed-in account: what this browser supports, turning alerts on and off, and keeping the
// server's record of this browser in step with who is signed in. A refused permission or a failure only means no browser
// alerts: the bell and the in-app sound keep working.
//
// Only the VAPID PUBLIC key is here (VITE_WEB_PUSH_PUBLIC_KEY). The private key is a Supabase secret of the Edge Function.

export interface WebPushSubscriptionKeys {
  readonly endpoint: string
  /** base64url, unpadded, as the database expects. */
  readonly p256dh: string
  readonly authSecret: string
}

export interface WebPushApi {
  readonly registerWebPushSubscription: (subscription: WebPushSubscriptionKeys) => Promise<void>
  readonly removeWebPushSubscription: (endpoint: string) => Promise<void>
}

export type BrowserPushSupport = 'supported' | 'not-configured' | 'unsupported' | 'needs-home-screen'
export type BrowserPushStatus = Exclude<BrowserPushSupport, 'supported'> | 'on' | 'off' | 'blocked'

export interface BrowserPushEnvironment {
  readonly serviceWorker: Pick<ServiceWorkerContainer, 'getRegistration' | 'register' | 'ready'> | null
  readonly notificationPermission: () => NotificationPermission | null
  readonly requestNotificationPermission: () => Promise<NotificationPermission>
  readonly hasPushManager: boolean
  /** iPhone and iPad allow browser alerts only for a site added to the Home Screen (iOS 16.4 and later). */
  readonly isAppleMobile: boolean
  readonly isStandalone: boolean
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null
}

/** Which account turned alerts on in this browser, so another account signing in here never inherits them. */
export const pushAccountStorageKey = 'washlink.browserAlerts.account'
const readyTimeoutMilliseconds = 10_000

export function browserPushEnvironment(): BrowserPushEnvironment {
  const hasWindow = typeof window !== 'undefined'
  const userAgent = hasWindow ? window.navigator.userAgent : ''
  const isAppleMobile = /iPad|iPhone|iPod/.test(userAgent)
    || (hasWindow && window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1)
  let storage: BrowserPushEnvironment['storage'] = null
  try {
    storage = hasWindow ? window.localStorage : null
  } catch {
    storage = null
  }
  return {
    serviceWorker: hasWindow && 'serviceWorker' in window.navigator ? window.navigator.serviceWorker : null,
    notificationPermission: () => (hasWindow && 'Notification' in window ? window.Notification.permission : null),
    requestNotificationPermission: () => window.Notification.requestPermission(),
    hasPushManager: hasWindow && 'PushManager' in window,
    isAppleMobile,
    isStandalone: hasWindow && ((typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches)
      || (window.navigator as Navigator & { readonly standalone?: boolean }).standalone === true),
    storage,
  }
}

export function browserPushSupport(environment: BrowserPushEnvironment, publicKey: string | undefined): BrowserPushSupport {
  if (publicKey === undefined || !/^B[A-Za-z0-9_-]{86}$/.test(publicKey)) {
    return 'not-configured'
  }
  const hasApis = environment.serviceWorker !== null && environment.hasPushManager && environment.notificationPermission() !== null
  if (environment.isAppleMobile && !environment.isStandalone) {
    return 'needs-home-screen'
  }
  return hasApis ? 'supported' : 'unsupported'
}

/** The VAPID public key as the bytes `pushManager.subscribe` wants. */
export function applicationServerKey(publicKey: string): Uint8Array<ArrayBuffer> {
  const base64 = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  const binary = window.atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function unpadded(value: string | undefined): string | null {
  return value === undefined ? null : value.replace(/=+$/, '')
}

/** The parts of a subscription the server stores, unpadded; null when the browser handed back something unexpected. */
export function subscriptionKeys(subscription: PushSubscriptionJSON): WebPushSubscriptionKeys | null {
  const p256dh = unpadded(subscription.keys?.p256dh)
  const authSecret = unpadded(subscription.keys?.auth)
  const endpoint = subscription.endpoint
  if (endpoint === undefined || p256dh === null || authSecret === null
      || !/^B[A-Za-z0-9_-]{86}$/.test(p256dh) || !/^[A-Za-z0-9_-]{22}$/.test(authSecret)) {
    return null
  }
  return { endpoint, p256dh, authSecret }
}

function sameKey(subscription: PushSubscription, expected: Uint8Array): boolean {
  const current = subscription.options.applicationServerKey
  if (current === null) {
    return false
  }
  const bytes = new Uint8Array(current)
  return bytes.length === expected.length && bytes.every((byte, index) => byte === expected[index])
}

async function withTimeout<T>(promise: Promise<T>, milliseconds: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { reject(new Error('The browser took too long to answer.')) }, milliseconds)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function currentSubscription(environment: BrowserPushEnvironment): Promise<PushSubscription | null> {
  const registration = await environment.serviceWorker?.getRegistration()
  return registration === undefined ? null : await registration.pushManager.getSubscription()
}

/** What the alerts control shows. Never asks for permission. */
export async function readBrowserPushStatus(environment: BrowserPushEnvironment, publicKey: string | undefined,
  accountIdentifier: string): Promise<BrowserPushStatus> {
  const support = browserPushSupport(environment, publicKey)
  if (support !== 'supported') {
    return support
  }
  if (environment.notificationPermission() === 'denied') {
    return 'blocked'
  }
  const subscription = await currentSubscription(environment).catch(() => null)
  const isThisAccount = environment.storage?.getItem(pushAccountStorageKey) === accountIdentifier
  return subscription !== null && isThisAccount && environment.notificationPermission() === 'granted' ? 'on' : 'off'
}

async function subscribeAndSave(serviceWorker: NonNullable<BrowserPushEnvironment['serviceWorker']>, environment: BrowserPushEnvironment,
  api: WebPushApi, publicKey: string, accountIdentifier: string): Promise<void> {
  // The site registers its worker in production builds; register it here too in case this page loaded before it did.
  if (await serviceWorker.getRegistration() === undefined) {
    await serviceWorker.register('/sw.js')
  }
  const registration = await withTimeout(serviceWorker.ready, readyTimeoutMilliseconds)
  const serverKey = applicationServerKey(publicKey)
  let subscription = await registration.pushManager.getSubscription()
  if (subscription !== null && !sameKey(subscription, serverKey)) {
    // Made with an older key: the push services would refuse our messages for it.
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: serverKey })
  const keys = subscriptionKeys(subscription.toJSON())
  if (keys === null) {
    await subscription.unsubscribe().catch(() => false)
    throw new Error('This browser returned a subscription WashLink cannot use.')
  }
  await api.registerWebPushSubscription(keys)
  environment.storage?.setItem(pushAccountStorageKey, accountIdentifier)
}

/**
 * Called from the person's own click: asks for permission, subscribes this browser and saves it for this account.
 * Returns the new status; 'blocked' when the person (or the browser) refused.
 */
export async function turnOnBrowserPush(environment: BrowserPushEnvironment, api: WebPushApi, publicKey: string | undefined,
  accountIdentifier: string): Promise<BrowserPushStatus> {
  const support = browserPushSupport(environment, publicKey)
  if (support !== 'supported' || publicKey === undefined || environment.serviceWorker === null) {
    return support === 'supported' ? 'unsupported' : support
  }
  const permission = await environment.requestNotificationPermission()
  if (permission !== 'granted') {
    return permission === 'denied' ? 'blocked' : 'off'
  }
  await subscribeAndSave(environment.serviceWorker, environment, api, publicKey, accountIdentifier)
  return 'on'
}

/**
 * Stops browser alerts here: the server forgets this browser, then the browser drops the subscription. Signing out keeps the
 * note of who turned alerts on, so they come back by themselves when that same account signs in again (as on the phone);
 * turning them off by hand removes it.
 */
export async function turnOffBrowserPush(environment: BrowserPushEnvironment, api: WebPushApi,
  reason: 'turned-off' | 'signed-out'): Promise<void> {
  const subscription = await currentSubscription(environment).catch(() => null)
  if (reason === 'turned-off') {
    environment.storage?.removeItem(pushAccountStorageKey)
  }
  if (subscription === null) {
    return
  }
  await api.removeWebPushSubscription(subscription.endpoint).catch(() => undefined)
  await subscription.unsubscribe().catch(() => false)
}

/**
 * On each visit, without asking for anything: re-saves this browser for the account that turned alerts on (the browser may
 * have renewed its subscription, or the account signed out and back in), and drops a subscription another account left here.
 */
export async function refreshBrowserPush(environment: BrowserPushEnvironment, api: WebPushApi, publicKey: string | undefined,
  accountIdentifier: string): Promise<void> {
  if (browserPushSupport(environment, publicKey) !== 'supported' || publicKey === undefined || environment.serviceWorker === null
      || environment.notificationPermission() !== 'granted') {
    return
  }
  const subscription = await currentSubscription(environment)
  if (environment.storage?.getItem(pushAccountStorageKey) !== accountIdentifier) {
    await subscription?.unsubscribe().catch(() => false)
    return
  }
  if (subscription === null) {
    await subscribeAndSave(environment.serviceWorker, environment, api, publicKey, accountIdentifier)
    return
  }
  const keys = subscriptionKeys(subscription.toJSON())
  if (keys !== null) {
    await api.registerWebPushSubscription(keys)
  }
}

/**
 * Before signing out: the server forgets this browser, so whoever uses it next gets no alerts for this account. Never holds
 * up the sign-out for long, and never fails it.
 */
export async function stopBrowserPushBeforeSignOut(environment: BrowserPushEnvironment, api: WebPushApi): Promise<void> {
  await withTimeout(turnOffBrowserPush(environment, api, 'signed-out'), 4000).catch(() => undefined)
}
