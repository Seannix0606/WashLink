import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

// Runs frontend/public/sw.js in a fake service worker scope. A real browser's notification sound, vibration and focus
// behaviour can't be checked here; this proves what the worker asks the browser to do.
const source = readFileSync('public/sw.js', 'utf8')

interface FakeWindow {
  readonly url: string
  readonly visibilityState: 'visible' | 'hidden'
  readonly postMessage: ReturnType<typeof vi.fn>
  readonly focus: ReturnType<typeof vi.fn>
}

type Listener = (event: Record<string, unknown>) => void

function fakeWindow(visibilityState: 'visible' | 'hidden', url = 'https://washlink.example/'): FakeWindow {
  return { url, visibilityState, postMessage: vi.fn(), focus: vi.fn(() => Promise.resolve()) }
}

function loadWorker(windows: readonly FakeWindow[]): {
  readonly listeners: Map<string, Listener>
  readonly showNotification: ReturnType<typeof vi.fn>
  readonly openWindow: ReturnType<typeof vi.fn>
} {
  const listeners = new Map<string, Listener>()
  const showNotification = vi.fn(() => Promise.resolve())
  const openWindow = vi.fn(() => Promise.resolve(null))
  const scope = {
    addEventListener: (type: string, listener: Listener): void => { listeners.set(type, listener) },
    skipWaiting: (): void => undefined,
    clients: { matchAll: (): Promise<readonly FakeWindow[]> => Promise.resolve(windows), claim: (): Promise<void> => Promise.resolve(), openWindow },
    registration: { showNotification, pushManager: { subscribe: vi.fn(() => Promise.resolve({})) } },
    location: { origin: 'https://washlink.example' },
  }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval -- the worker file is plain script, run here in a fake scope
  const runWorker = new Function('self', 'caches', 'fetch', source) as (self: unknown, caches: unknown, fetch: unknown) => void
  runWorker(scope, {}, (): Promise<never> => Promise.reject(new Error('offline')))
  return { listeners, showNotification, openWindow }
}

async function dispatch(listener: Listener | undefined, event: Record<string, unknown>): Promise<void> {
  let pending: Promise<unknown> = Promise.resolve()
  listener?.({ ...event, waitUntil: (promise: Promise<unknown>): void => { pending = promise } })
  await pending
}

function pushData(value: unknown): { readonly json: () => unknown } {
  return { json: (): unknown => (typeof value === 'string' ? JSON.parse(value) : value) }
}

describe('service worker push', () => {
  it('shows the alert with sound and vibration when no WashLink page is on screen', async () => {
    const hidden = fakeWindow('hidden')
    const worker = loadWorker([hidden])
    await dispatch(worker.listeners.get('push'), { data: pushData({
      title: 'New booking request', body: 'A customer near your service area needs a wash.', tag: 'service_booking.request:b1', requireInteraction: true,
    }) })
    expect(worker.showNotification).toHaveBeenCalledWith('New booking request', expect.objectContaining({
      body: 'A customer near your service area needs a wash.', tag: 'service_booking.request:b1', renotify: true, silent: false,
      vibrate: [300, 120, 300], requireInteraction: true, icon: '/icon-192.png',
    }))
    expect(hidden.postMessage).toHaveBeenCalledWith({ type: 'washlink:push' })
  })

  it('is silent, with no vibration pattern, while a WashLink page is on screen (the page plays its own sound)', async () => {
    const visible = fakeWindow('visible')
    const worker = loadWorker([visible])
    await dispatch(worker.listeners.get('push'), { data: pushData({ title: 'New message', body: 'Ana sent you a message.', tag: 'm:1' }) })
    const [, options] = worker.showNotification.mock.calls[0] as [string, Record<string, unknown>]
    expect(options.silent).toBe(true)
    expect(options).not.toHaveProperty('vibrate')
    expect(visible.postMessage).toHaveBeenCalledWith({ type: 'washlink:push' })
  })

  it('still shows an alert for an empty or unreadable message, as browsers require', async () => {
    const worker = loadWorker([])
    await dispatch(worker.listeners.get('push'), { data: null })
    await dispatch(worker.listeners.get('push'), { data: { json: (): never => { throw new SyntaxError('not json') } } })
    await dispatch(worker.listeners.get('push'), { data: pushData({ title: 7, body: { html: '<b>x</b>' } }) })
    expect(worker.showNotification.mock.calls.map(([title]) => title as string)).toEqual(['WashLink', 'WashLink', 'WashLink'])
    expect(worker.showNotification.mock.calls.map(([, options]) => (options as { body: string }).body)).toEqual(['', '', ''])
  })

  it('keeps text within the notification limits', async () => {
    const worker = loadWorker([])
    await dispatch(worker.listeners.get('push'), { data: pushData({ title: 'T'.repeat(500), body: 'B'.repeat(900) }) })
    const [title, options] = worker.showNotification.mock.calls[0] as [string, { body: string }]
    expect(title).toHaveLength(120)
    expect(options.body).toHaveLength(400)
  })
})

describe('service worker notification click', () => {
  it('brings an open WashLink page forward', async () => {
    const open = fakeWindow('hidden')
    const worker = loadWorker([open])
    const close = vi.fn()
    await dispatch(worker.listeners.get('notificationclick'), { notification: { close, data: { opens: 'https://evil.example/' } } })
    expect(close).toHaveBeenCalled()
    expect(open.focus).toHaveBeenCalled()
    expect(worker.openWindow).not.toHaveBeenCalled()
  })

  it('opens WashLink itself otherwise, never an address from the message', async () => {
    const elsewhere = fakeWindow('visible', 'https://evil.example/')
    const worker = loadWorker([elsewhere])
    await dispatch(worker.listeners.get('notificationclick'), { notification: { close: vi.fn(), data: { opens: 'https://evil.example/' } } })
    expect(elsewhere.focus).not.toHaveBeenCalled()
    expect(worker.openWindow).toHaveBeenCalledWith('/')
  })
})
