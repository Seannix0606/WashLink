// WashLink service worker. It makes the site installable, shows a small offline page when there is no connection, and shows
// browser alerts (Web Push). It never caches the app or any data, so a new release and live booking status always come from the network.
const OFFLINE_CACHE = 'washlink-offline-v1'

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(OFFLINE_CACHE).then((cache) => cache.add('/offline.html')))
  self.skipWaiting()
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== OFFLINE_CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  if (event.request.mode !== 'navigate') {
    return
  }
  event.respondWith(fetch(event.request).catch(() => caches.match('/offline.html')))
})

// Browser alerts (Web Push). The message is encrypted by the server for this browser only and holds the notification's
// title and body (supabase/functions/send-service-push). It never carries a link: a click always opens WashLink itself.
// Every push shows a notification, as browsers require. When a WashLink page is already on screen, the notification is
// silent and the page plays its own short sound instead, so the alert is heard once.
self.addEventListener('push', (event) => {
  event.waitUntil(showPushNotification(event))
})

function textField(value, maxLength) {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

async function showPushNotification(event) {
  let message = {}
  try {
    message = event.data ? event.data.json() : {}
  } catch {
    message = {}
  }
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const isOnScreen = windows.some((client) => client.visibilityState === 'visible')
  for (const client of windows) {
    client.postMessage({ type: 'washlink:push' })
  }
  const options = {
    body: textField(message.body, 400),
    tag: textField(message.tag, 160) || 'washlink',
    // A newer alert about the same booking replaces the older one, and still makes a sound.
    renotify: true,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    silent: isOnScreen,
    requireInteraction: message.requireInteraction === true,
    data: { opens: '/' },
  }
  if (!isOnScreen) {
    // Android phones vibrate; other browsers ignore it. A silent notification may not have a pattern at all.
    options.vibrate = [300, 120, 300]
  }
  await self.registration.showNotification(textField(message.title, 120) || 'WashLink', options)
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openWashLink())
})

async function openWashLink() {
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const open = windows.find((client) => new URL(client.url).origin === self.location.origin)
  if (open) {
    await open.focus()
    return
  }
  await self.clients.openWindow('/')
}

// The browser renewed this subscription. The page saves the new one with the server the next time WashLink is opened.
self.addEventListener('pushsubscriptionchange', (event) => {
  const options = event.oldSubscription ? event.oldSubscription.options : null
  if (options && options.applicationServerKey) {
    event.waitUntil(self.registration.pushManager.subscribe(options).catch(() => undefined))
  }
})
