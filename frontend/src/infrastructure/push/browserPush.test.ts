import { describe, expect, it, vi, type Mock } from 'vitest'
import {
  applicationServerKey,
  browserPushSupport,
  pushAccountStorageKey,
  readBrowserPushStatus,
  refreshBrowserPush,
  stopBrowserPushBeforeSignOut,
  subscriptionKeys,
  turnOffBrowserPush,
  turnOnBrowserPush,
  type BrowserPushEnvironment,
  type WebPushApi,
} from './browserPush'

// A fake browser: the real Push API needs a real browser and a push service, so this checks only WashLink's own steps.
const publicKey = `B${'A'.repeat(86)}`
const otherPublicKey = `B${'Q'.repeat(86)}`
const p256dh = `B${'C'.repeat(86)}`
const authSecret = 'D'.repeat(22)
const endpoint = 'https://fcm.googleapis.com/fcm/send/browser-push-test'
const account = 'account-a'

interface FakeSubscription {
  readonly endpoint: string
  readonly options: { readonly applicationServerKey: ArrayBuffer | null }
  readonly toJSON: () => PushSubscriptionJSON
  readonly unsubscribe: Mock<() => Promise<boolean>>
}

function fakeSubscription(withKey: string, json: PushSubscriptionJSON = { endpoint, keys: { p256dh: `${p256dh}=`, auth: `${authSecret}==` } }): FakeSubscription {
  return {
    endpoint: json.endpoint ?? endpoint,
    options: { applicationServerKey: applicationServerKey(withKey).buffer },
    toJSON: () => json,
    unsubscribe: vi.fn<() => Promise<boolean>>(() => Promise.resolve(true)),
  }
}

interface FakeBrowser {
  readonly environment: BrowserPushEnvironment
  readonly api: {
    readonly registerWebPushSubscription: Mock<WebPushApi['registerWebPushSubscription']>
    readonly removeWebPushSubscription: Mock<WebPushApi['removeWebPushSubscription']>
  }
  readonly storage: Map<string, string>
  readonly subscribe: Mock<(subscribeOptions: PushSubscriptionOptionsInit) => Promise<FakeSubscription>>
  readonly register: Mock<() => Promise<unknown>>
  readonly requestPermission: Mock<() => Promise<NotificationPermission>>
  current: () => FakeSubscription | null
}

function fakeBrowser(options: {
  readonly permission?: NotificationPermission
  readonly answer?: NotificationPermission
  readonly subscription?: FakeSubscription | null
  readonly hasWorker?: boolean
  readonly isAppleMobile?: boolean
  readonly isStandalone?: boolean
  readonly storedAccount?: string
} = {}): FakeBrowser {
  let permission: NotificationPermission = options.permission ?? 'default'
  let subscription: FakeSubscription | null = options.subscription ?? null
  let hasWorker = options.hasWorker ?? true
  const storage = new Map<string, string>(options.storedAccount === undefined ? [] : [[pushAccountStorageKey, options.storedAccount]])
  // Unsubscribing really drops the subscription from this fake browser.
  const dropOnUnsubscribe = (made: FakeSubscription): FakeSubscription => {
    made.unsubscribe.mockImplementation(() => {
      if (subscription === made) {
        subscription = null
      }
      return Promise.resolve(true)
    })
    return made
  }
  if (subscription !== null) {
    dropOnUnsubscribe(subscription)
  }
  const subscribe = vi.fn((subscribeOptions: PushSubscriptionOptionsInit): Promise<FakeSubscription> => {
    const key = subscribeOptions.applicationServerKey as Uint8Array
    const made = dropOnUnsubscribe({
      ...fakeSubscription(publicKey),
      options: { applicationServerKey: new Uint8Array(key).buffer },
    })
    subscription = made
    return Promise.resolve(made)
  })
  const registration = {
    pushManager: {
      getSubscription: (): Promise<FakeSubscription | null> => Promise.resolve(subscription),
      subscribe,
    },
  }
  const register = vi.fn((): Promise<unknown> => { hasWorker = true; return Promise.resolve(registration) })
  const requestPermission = vi.fn((): Promise<NotificationPermission> => { permission = options.answer ?? 'granted'; return Promise.resolve(permission) })
  const environment: BrowserPushEnvironment = {
    serviceWorker: {
      getRegistration: () => Promise.resolve(hasWorker ? registration : undefined),
      register,
      ready: Promise.resolve(registration),
    } as unknown as BrowserPushEnvironment['serviceWorker'],
    notificationPermission: () => permission,
    requestNotificationPermission: requestPermission,
    hasPushManager: true,
    isAppleMobile: options.isAppleMobile ?? false,
    isStandalone: options.isStandalone ?? false,
    storage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
      removeItem: (key: string) => { storage.delete(key) },
    },
  }
  const api = {
    registerWebPushSubscription: vi.fn<WebPushApi['registerWebPushSubscription']>(() => Promise.resolve()),
    removeWebPushSubscription: vi.fn<WebPushApi['removeWebPushSubscription']>(() => Promise.resolve()),
  }
  return {
    environment, api, storage, subscribe, register, requestPermission,
    current: () => subscription,
  }
}

describe('what this browser supports', () => {
  it('offers nothing without a valid public key on the site', () => {
    const { environment } = fakeBrowser()
    expect(browserPushSupport(environment, undefined)).toBe('not-configured')
    expect(browserPushSupport(environment, 'not-a-key')).toBe('not-configured')
    expect(browserPushSupport(environment, publicKey)).toBe('supported')
  })

  it('asks iPhone and iPad users to add WashLink to the Home Screen first', () => {
    expect(browserPushSupport(fakeBrowser({ isAppleMobile: true }).environment, publicKey)).toBe('needs-home-screen')
    expect(browserPushSupport(fakeBrowser({ isAppleMobile: true, isStandalone: true }).environment, publicKey)).toBe('supported')
  })

  it('says so when the browser has no push support', () => {
    const { environment } = fakeBrowser()
    expect(browserPushSupport({ ...environment, hasPushManager: false }, publicKey)).toBe('unsupported')
    expect(browserPushSupport({ ...environment, serviceWorker: null }, publicKey)).toBe('unsupported')
    expect(browserPushSupport({ ...environment, notificationPermission: () => null }, publicKey)).toBe('unsupported')
  })
})

describe('subscription keys', () => {
  it('strips padding and refuses keys of the wrong shape', () => {
    expect(subscriptionKeys({ endpoint, keys: { p256dh: `${p256dh}=`, auth: `${authSecret}==` } })).toEqual({ endpoint, p256dh, authSecret })
    expect(subscriptionKeys({ endpoint, keys: { p256dh: 'short', auth: authSecret } })).toBeNull()
    expect(subscriptionKeys({ endpoint, keys: { p256dh } })).toBeNull()
    expect(subscriptionKeys({ keys: { p256dh, auth: authSecret } })).toBeNull()
  })

  it('turns the public key into the 65 bytes the browser subscribes with', () => {
    const bytes = applicationServerKey(publicKey)
    expect(bytes).toHaveLength(65)
    expect(bytes[0]).toBe(4)
  })
})

describe('turning alerts on', () => {
  it('asks for permission only then, subscribes, and saves this browser for this account', async () => {
    const browser = fakeBrowser()
    await expect(readBrowserPushStatus(browser.environment, publicKey, account)).resolves.toBe('off')
    expect(browser.requestPermission).not.toHaveBeenCalled()

    await expect(turnOnBrowserPush(browser.environment, browser.api, publicKey, account)).resolves.toBe('on')
    expect(browser.requestPermission).toHaveBeenCalledTimes(1)
    expect(browser.subscribe).toHaveBeenCalledWith(expect.objectContaining({ userVisibleOnly: true }))
    expect(browser.api.registerWebPushSubscription).toHaveBeenCalledWith({ endpoint, p256dh, authSecret })
    expect(browser.storage.get(pushAccountStorageKey)).toBe(account)
    await expect(readBrowserPushStatus(browser.environment, publicKey, account)).resolves.toBe('on')
  })

  it('a refusal only means no browser alerts: nothing is subscribed or saved', async () => {
    const blocked = fakeBrowser({ answer: 'denied' })
    await expect(turnOnBrowserPush(blocked.environment, blocked.api, publicKey, account)).resolves.toBe('blocked')
    expect(blocked.subscribe).not.toHaveBeenCalled()
    expect(blocked.api.registerWebPushSubscription).not.toHaveBeenCalled()
    await expect(readBrowserPushStatus(blocked.environment, publicKey, account)).resolves.toBe('blocked')

    const dismissed = fakeBrowser({ answer: 'default' })
    await expect(turnOnBrowserPush(dismissed.environment, dismissed.api, publicKey, account)).resolves.toBe('off')
    expect(dismissed.subscribe).not.toHaveBeenCalled()
  })

  it('registers the service worker when the page loaded before it', async () => {
    const browser = fakeBrowser({ hasWorker: false })
    await expect(turnOnBrowserPush(browser.environment, browser.api, publicKey, account)).resolves.toBe('on')
    expect(browser.register).toHaveBeenCalledWith('/sw.js')
  })

  it('replaces a subscription made with an older key', async () => {
    const old = fakeSubscription(otherPublicKey)
    const browser = fakeBrowser({ permission: 'granted', subscription: old })
    await turnOnBrowserPush(browser.environment, browser.api, publicKey, account)
    expect(old.unsubscribe).toHaveBeenCalled()
    expect(browser.subscribe).toHaveBeenCalled()
  })

  it('drops a subscription the server could not use', async () => {
    const browser = fakeBrowser({ permission: 'granted' })
    browser.subscribe.mockImplementationOnce(() => Promise.resolve(fakeSubscription(publicKey, { endpoint, keys: { p256dh: 'bad', auth: 'bad' } })))
    await expect(turnOnBrowserPush(browser.environment, browser.api, publicKey, account)).rejects.toThrow()
    expect(browser.api.registerWebPushSubscription).not.toHaveBeenCalled()
  })
})

describe('turning alerts off and signing out', () => {
  it('turning off removes this browser from the server and forgets who turned it on', async () => {
    const subscription = fakeSubscription(publicKey)
    const browser = fakeBrowser({ permission: 'granted', subscription, storedAccount: account })
    await turnOffBrowserPush(browser.environment, browser.api, 'turned-off')
    expect(browser.api.removeWebPushSubscription).toHaveBeenCalledWith(endpoint)
    expect(subscription.unsubscribe).toHaveBeenCalled()
    expect(browser.storage.has(pushAccountStorageKey)).toBe(false)
  })

  it('signing out removes this browser too, but alerts come back when the same account signs in again', async () => {
    const subscription = fakeSubscription(publicKey)
    const browser = fakeBrowser({ permission: 'granted', subscription, storedAccount: account })
    await stopBrowserPushBeforeSignOut(browser.environment, browser.api)
    expect(browser.api.removeWebPushSubscription).toHaveBeenCalledWith(endpoint)
    expect(browser.storage.get(pushAccountStorageKey)).toBe(account)

    browser.subscribe.mockClear()
    await refreshBrowserPush(browser.environment, browser.api, publicKey, account)
    expect(browser.requestPermission).not.toHaveBeenCalled()
    expect(browser.subscribe).toHaveBeenCalledTimes(1)
    expect(browser.api.registerWebPushSubscription).toHaveBeenCalledWith({ endpoint, p256dh, authSecret })
  })

  it('never fails or holds up a sign-out', async () => {
    const browser = fakeBrowser({ permission: 'granted', subscription: fakeSubscription(publicKey), storedAccount: account })
    browser.api.removeWebPushSubscription.mockImplementation(() => Promise.reject(new Error('offline')))
    await expect(stopBrowserPushBeforeSignOut(browser.environment, browser.api)).resolves.toBeUndefined()
    await expect(stopBrowserPushBeforeSignOut({ ...browser.environment, serviceWorker: null }, browser.api)).resolves.toBeUndefined()
  })
})

describe('each visit', () => {
  it('re-saves this browser for the account that turned alerts on', async () => {
    const browser = fakeBrowser({ permission: 'granted', subscription: fakeSubscription(publicKey), storedAccount: account })
    await refreshBrowserPush(browser.environment, browser.api, publicKey, account)
    expect(browser.api.registerWebPushSubscription).toHaveBeenCalledWith({ endpoint, p256dh, authSecret })
  })

  it('drops what another account left in this browser, and never subscribes for someone who did not ask', async () => {
    const leftover = fakeSubscription(publicKey)
    const browser = fakeBrowser({ permission: 'granted', subscription: leftover, storedAccount: 'account-b' })
    await refreshBrowserPush(browser.environment, browser.api, publicKey, account)
    expect(leftover.unsubscribe).toHaveBeenCalled()
    expect(browser.api.registerWebPushSubscription).not.toHaveBeenCalled()
    await expect(readBrowserPushStatus(browser.environment, publicKey, account)).resolves.toBe('off')

    const fresh = fakeBrowser({ permission: 'granted' })
    await refreshBrowserPush(fresh.environment, fresh.api, publicKey, account)
    expect(fresh.subscribe).not.toHaveBeenCalled()
  })

  it('does nothing without permission', async () => {
    const browser = fakeBrowser({ permission: 'default', storedAccount: account })
    await refreshBrowserPush(browser.environment, browser.api, publicKey, account)
    expect(browser.subscribe).not.toHaveBeenCalled()
    expect(browser.requestPermission).not.toHaveBeenCalled()
  })
})
