// The Edge Function's Web Push code (supabase/functions/send-service-push/webPush.ts), run under Node's Web Crypto. The
// encryption is checked against the RFC 8291 Appendix A test vector and by decrypting as a browser would. Node only: the
// function has never been deployed or run on Deno, and no real browser push service has received one of these messages.
import { describe, expect, it } from 'vitest'
import {
  base64UrlToBytes,
  buildWebPushRequest,
  bytesToBase64Url,
  encryptWebPushPayload,
  importP256PrivateKey,
  importVapidKeys,
  isAllowedWebPushEndpoint,
  vapidAuthorization,
  webPushOutcome,
} from '../../../../supabase/functions/send-service-push/webPush.ts'

// RFC 8291, Appendix A.
const rfc = {
  plaintext: 'When I grow up, I want to be a watermelon',
  serverPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  serverPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  browserPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  browserPrivate: 'q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  authSecret: 'BTBZMqHH6r4Tts7J_aSIgg',
  header: 'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  ciphertext: '8pfeW0KbunFT06SuDKoJH9Ql87S1QUrdirN6GcG7sFz1y1sqLgVi1VhjVkHsUoEsbI_0LpXMuGvnzQ',
}

const encoder = new TextEncoder()

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const cryptoKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, data))
}

async function expand(salt: Uint8Array<ArrayBuffer>, material: Uint8Array<ArrayBuffer>, info: Uint8Array<ArrayBuffer>, length: number): Promise<Uint8Array<ArrayBuffer>> {
  const prk = await hmac(salt, material)
  const withCounter = new Uint8Array([...info, 1])
  return (await hmac(prk, withCounter)).slice(0, length)
}

/** What a browser does with a push body (RFC 8291 section 3 and RFC 8188), written independently of the sender. */
async function decryptAsBrowser(body: Uint8Array, browserPrivate: string, browserPublic: string, authSecret: string): Promise<string> {
  const salt = body.slice(0, 16)
  const recordSize = new DataView(body.buffer, body.byteOffset + 16, 4).getUint32(0)
  const keyIdLength = body[20]
  const serverPublic = body.slice(21, 21 + keyIdLength)
  const record = body.slice(21 + keyIdLength)
  expect(recordSize).toBe(4096)
  expect(keyIdLength).toBe(65)

  const browserKey = await importP256PrivateKey(browserPrivate, browserPublic, 'ECDH')
  const serverKey = await crypto.subtle.importKey('raw', serverPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: serverKey }, browserKey, 256))
  const keyInfo = new Uint8Array([...encoder.encode('WebPush: info\0'), ...base64UrlToBytes(browserPublic), ...serverPublic])
  const ikm = await expand(base64UrlToBytes(authSecret), shared, keyInfo, 32)
  const cek = await expand(salt, ikm, encoder.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await expand(salt, ikm, encoder.encode('Content-Encoding: nonce\0'), 12)
  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['decrypt'])
  const padded = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, aesKey, record))
  expect(padded[padded.length - 1]).toBe(2)
  return new TextDecoder().decode(padded.slice(0, -1))
}

async function newBrowserSubscription(): Promise<{ readonly p256dh: string; readonly privateKey: string; readonly authSecret: string }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return {
    p256dh: bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    privateKey: jwk.d ?? '',
    authSecret: bytesToBase64Url(crypto.getRandomValues(new Uint8Array(16))),
  }
}

async function newVapidKeyPair(): Promise<{ readonly publicKey: string; readonly privateKey: string; readonly verifyKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  return {
    publicKey: bytesToBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))),
    privateKey: jwk.d ?? '',
    verifyKey: pair.publicKey,
  }
}

describe('web push encryption (RFC 8291)', () => {
  it('reproduces the RFC 8291 Appendix A message byte for byte', async () => {
    const body = await encryptWebPushPayload(encoder.encode(rfc.plaintext), rfc.browserPublic, rfc.authSecret, {
      salt: base64UrlToBytes(rfc.salt),
      serverKeyPair: { privateKey: await importP256PrivateKey(rfc.serverPrivate, rfc.serverPublic, 'ECDH'), publicKey: base64UrlToBytes(rfc.serverPublic) },
    })
    expect(bytesToBase64Url(body.slice(0, 86))).toBe(rfc.header)
    expect(bytesToBase64Url(body.slice(86))).toBe(rfc.ciphertext)
  })

  it('decrypts the RFC message as the browser in the RFC', async () => {
    const body = new Uint8Array([...base64UrlToBytes(rfc.header), ...base64UrlToBytes(rfc.ciphertext)])
    await expect(decryptAsBrowser(body, rfc.browserPrivate, rfc.browserPublic, rfc.authSecret)).resolves.toBe(rfc.plaintext)
  })

  it('uses a new salt and server key for every message, and the browser can read each one', async () => {
    const browser = await newBrowserSubscription()
    const first = await encryptWebPushPayload(encoder.encode('{"title":"New message"}'), browser.p256dh, browser.authSecret)
    const second = await encryptWebPushPayload(encoder.encode('{"title":"New message"}'), browser.p256dh, browser.authSecret)
    expect(bytesToBase64Url(first.slice(0, 16))).not.toBe(bytesToBase64Url(second.slice(0, 16)))
    expect(bytesToBase64Url(first.slice(21, 86))).not.toBe(bytesToBase64Url(second.slice(21, 86)))
    await expect(decryptAsBrowser(first, browser.privateKey, browser.p256dh, browser.authSecret)).resolves.toBe('{"title":"New message"}')
    await expect(decryptAsBrowser(second, browser.privateKey, browser.p256dh, browser.authSecret)).resolves.toBe('{"title":"New message"}')
  })

  it('refuses malformed browser keys and a message too long for one record', async () => {
    const browser = await newBrowserSubscription()
    await expect(encryptWebPushPayload(encoder.encode('x'), 'AAAA', browser.authSecret)).rejects.toThrow()
    await expect(encryptWebPushPayload(encoder.encode('x'), browser.p256dh, 'AAAA')).rejects.toThrow()
    await expect(encryptWebPushPayload(new Uint8Array(4080), browser.p256dh, browser.authSecret)).rejects.toThrow('too long')
    await expect(encryptWebPushPayload(new Uint8Array(4079), browser.p256dh, browser.authSecret)).resolves.toHaveLength(86 + 4079 + 1 + 16)
  })
})

describe('VAPID (RFC 8292)', () => {
  it('signs a 12-hour token for the push service origin that the public key verifies', async () => {
    const vapid = await newVapidKeyPair()
    const keys = await importVapidKeys(vapid.publicKey, vapid.privateKey, 'mailto:alerts@washlink.example')
    const now = new Date('2026-11-30T08:00:00Z')
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc:def', keys, now)
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header)
    expect(match).not.toBeNull()
    const [, encodedHeader, encodedClaims, encodedSignature, publicKey] = match ?? []
    expect(publicKey).toBe(vapid.publicKey)
    expect(JSON.parse(new TextDecoder().decode(base64UrlToBytes(encodedHeader)))).toEqual({ typ: 'JWT', alg: 'ES256' })
    expect(JSON.parse(new TextDecoder().decode(base64UrlToBytes(encodedClaims)))).toEqual({
      aud: 'https://fcm.googleapis.com', exp: Date.parse('2026-11-30T20:00:00Z') / 1000, sub: 'mailto:alerts@washlink.example',
    })
    const signature = base64UrlToBytes(encodedSignature)
    expect(signature).toHaveLength(64)
    await expect(crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, vapid.verifyKey, signature,
      encoder.encode(`${encodedHeader}.${encodedClaims}`))).resolves.toBe(true)
  })

  it('refuses a subject that is not a mailto: or https: contact, and a private key of the wrong size', async () => {
    const vapid = await newVapidKeyPair()
    await expect(importVapidKeys(vapid.publicKey, vapid.privateKey, 'alerts@washlink.example')).rejects.toThrow('subject')
    await expect(importVapidKeys(vapid.publicKey, vapid.privateKey, 'http://washlink.example')).rejects.toThrow('subject')
    await expect(importVapidKeys(vapid.publicKey, 'AAAA', 'https://washlink.example')).rejects.toThrow('32-byte')
  })
})

describe('push request', () => {
  it('sends an encrypted, high-urgency message the browser can read, with the given lifetime', async () => {
    const vapid = await newVapidKeyPair()
    const keys = await importVapidKeys(vapid.publicKey, vapid.privateKey, 'https://washlink.example/contact')
    const browser = await newBrowserSubscription()
    const endpoint = 'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABtest'
    const request = await buildWebPushRequest({ endpoint, p256dh: browser.p256dh, authSecret: browser.authSecret },
      '{"title":"Booking WL-abcdefgh"}', keys, 600.9, new Date())
    expect(request.url).toBe(endpoint)
    expect(request.init.headers).toMatchObject({ 'Content-Encoding': 'aes128gcm', TTL: '600', Urgency: 'high', 'Content-Type': 'application/octet-stream' })
    expect(request.init.headers.Authorization).toMatch(/^vapid t=.+, k=/)
    await expect(decryptAsBrowser(request.init.body, browser.privateKey, browser.p256dh, browser.authSecret)).resolves.toBe('{"title":"Booking WL-abcdefgh"}')
  })

  it('never builds a request to anything but a browser push service', async () => {
    const vapid = await newVapidKeyPair()
    const keys = await importVapidKeys(vapid.publicKey, vapid.privateKey, 'mailto:alerts@washlink.example')
    const browser = await newBrowserSubscription()
    await expect(buildWebPushRequest({ endpoint: 'https://evil.example/push', p256dh: browser.p256dh, authSecret: browser.authSecret },
      '{}', keys, 60, new Date())).rejects.toThrow('Not a browser push service')
  })

  it('treats 404 and 410 as a dropped subscription', () => {
    expect([201, 202, 404, 410, 413, 429, 500].map(webPushOutcome)).toEqual(['sent', 'sent', 'gone', 'gone', 'failed', 'failed', 'failed'])
  })
})

describe('push service endpoints', () => {
  it('allows Chrome, Firefox, Safari and Edge push services', () => {
    expect([
      'https://fcm.googleapis.com/fcm/send/abc:APA91b',
      'https://fcm.googleapis.com/wp/abc',
      'https://updates.push.services.mozilla.com/wpush/v2/gAAAA',
      'https://web.push.apple.com/QGuR',
      'https://wns2-par02p.notify.windows.com/w/?token=BQYAAA%2b',
    ].every(isAllowedWebPushEndpoint)).toBe(true)
  })

  // The same list the database refuses (j19_psh1_push_delivery: psh_only_browser_push_services_accepted).
  it('refuses every other address, including look-alikes', () => {
    expect([
      'https://evil.example/push',
      'http://fcm.googleapis.com/fcm/send/x',
      'https://fcm.googleapis.com.evil.example/x',
      'https://fcm.googleapis.com@evil.example/x',
      'https://user:pass@fcm.googleapis.com/x',
      'https://fcm.googleapis.com:8443/x',
      'https://evil.example/https://fcm.googleapis.com/x',
      'https://notify.windows.com.evil.example/x',
      'https://a.b.notify.windows.com/x',
      'https://localhost/x',
      'not a url',
      `https://fcm.googleapis.com/${'a'.repeat(1024)}`,
    ].some(isAllowedWebPushEndpoint)).toBe(false)
  })
})
