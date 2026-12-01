// Web Push for browsers: message encryption (RFC 8291, aes128gcm from RFC 8188) and VAPID sender identification (RFC 8292).
// Web Crypto only, no dependency, so the same file runs in the Edge Function (Deno) and under Vitest (Node). It is checked
// against the RFC 8291 Appendix A test vector in frontend/src/features/b2c/webPush.test.ts.
//
// The VAPID private key exists only as a Supabase secret read by the Edge Function. The browser only ever sees the public key.

type Bytes = Uint8Array<ArrayBuffer>

const encoder = new TextEncoder()

export function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function base64UrlToBytes(value: string): Bytes {
  if (!/^[A-Za-z0-9_-]*={0,2}$/.test(value)) {
    throw new Error('Not base64url.')
  }
  const base64 = value.replace(/=+$/, '').replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

function concat(...parts: readonly Uint8Array[]): Bytes {
  const joined = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    joined.set(part, offset)
    offset += part.length
  }
  return joined
}

async function hmacSha256(key: Bytes, data: Bytes): Promise<Bytes> {
  const hmacKey = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, data))
}

/** HKDF with SHA-256 for one output block (at most 32 bytes), as RFC 8291 uses it. */
async function hkdf(salt: Bytes, inputKeyMaterial: Bytes, info: Bytes, length: number): Promise<Bytes> {
  const pseudoRandomKey = await hmacSha256(salt, inputKeyMaterial)
  const output = await hmacSha256(pseudoRandomKey, concat(info, new Uint8Array([1])))
  return output.slice(0, length)
}

/**
 * The browsers' own push services: Chrome (FCM), Firefox, Safari and Edge (WNS). The host must be followed directly by '/',
 * so no user-info, port or look-alike host. Exactly the database's web_push_endpoint_is_allowed pattern (a test compares them).
 */
export const webPushEndpointPattern =
  /^https:\/\/(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]{1,63}\.notify\.windows\.com)\/[!-~]+$/

export function isAllowedWebPushEndpoint(endpoint: string): boolean {
  return endpoint.length <= 1024 && webPushEndpointPattern.test(endpoint)
}

function p256PublicKeyJwkParts(publicKey: Bytes): { readonly x: string; readonly y: string } {
  if (publicKey.length !== 65 || publicKey[0] !== 4) {
    throw new Error('Expected an uncompressed P-256 public key (65 bytes).')
  }
  return { x: bytesToBase64Url(publicKey.slice(1, 33)), y: bytesToBase64Url(publicKey.slice(33, 65)) }
}

/** Imports a P-256 private key given as its raw 32-byte scalar plus the matching public key, both base64url. */
export async function importP256PrivateKey(privateKey: string, publicKey: string, algorithm: 'ECDSA' | 'ECDH'): Promise<CryptoKey> {
  const privateBytes = base64UrlToBytes(privateKey)
  if (privateBytes.length !== 32) {
    throw new Error('Expected a 32-byte P-256 private key.')
  }
  const jwk: JsonWebKey = { kty: 'EC', crv: 'P-256', d: bytesToBase64Url(privateBytes), ...p256PublicKeyJwkParts(base64UrlToBytes(publicKey)) }
  return crypto.subtle.importKey('jwk', jwk, { name: algorithm, namedCurve: 'P-256' }, false, algorithm === 'ECDSA' ? ['sign'] : ['deriveBits'])
}

export interface ServerKeyPair {
  readonly privateKey: CryptoKey
  /** Uncompressed P-256 point, 65 bytes. */
  readonly publicKey: Bytes
}

export interface EncryptionOptions {
  /** Test only: a fixed salt and server key pair reproduce the RFC 8291 test vector. Normally both are new for every message. */
  readonly salt?: Bytes
  readonly serverKeyPair?: ServerKeyPair
}

const recordSize = 4096

/**
 * Encrypts one push message for one browser subscription (RFC 8291). The result is the whole request body: the aes128gcm
 * header (salt, record size, the server's one-time public key) followed by a single encrypted record.
 */
export async function encryptWebPushPayload(plaintext: Uint8Array, browserPublicKey: string, browserAuthSecret: string,
  options: EncryptionOptions = {}): Promise<Bytes> {
  const userAgentPublic = base64UrlToBytes(browserPublicKey)
  const authSecret = base64UrlToBytes(browserAuthSecret)
  if (userAgentPublic.length !== 65 || userAgentPublic[0] !== 4 || authSecret.length !== 16) {
    throw new Error('The browser subscription keys are malformed.')
  }
  if (plaintext.length > recordSize - 17) {
    throw new Error('The push message is too long.')
  }
  const serverKeyPair = options.serverKeyPair ?? await newServerKeyPair()
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16))

  const userAgentKey = await crypto.subtle.importKey('raw', userAgentPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const sharedSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: userAgentKey }, serverKeyPair.privateKey, 256))
  const keyInfo = concat(encoder.encode('WebPush: info\0'), userAgentPublic, serverKeyPair.publicKey)
  const inputKeyMaterial = await hkdf(authSecret, sharedSecret, keyInfo, 32)
  const contentEncryptionKey = await hkdf(salt, inputKeyMaterial, encoder.encode('Content-Encoding: aes128gcm\0'), 16)
  const nonce = await hkdf(salt, inputKeyMaterial, encoder.encode('Content-Encoding: nonce\0'), 12)

  const aesKey = await crypto.subtle.importKey('raw', contentEncryptionKey, { name: 'AES-GCM' }, false, ['encrypt'])
  // A single, last record: the content followed by the 0x02 delimiter and no padding.
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce, tagLength: 128 }, aesKey,
    concat(plaintext, new Uint8Array([2]))))

  const header = new Uint8Array(16 + 4 + 1 + 65)
  header.set(salt, 0)
  new DataView(header.buffer).setUint32(16, recordSize)
  header[20] = 65
  header.set(serverKeyPair.publicKey, 21)
  return concat(header, ciphertext)
}

async function newServerKeyPair(): Promise<ServerKeyPair> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
  return { privateKey: pair.privateKey, publicKey: new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)) }
}

export interface VapidKeys {
  /** base64url, 65-byte uncompressed P-256 point: the key the website subscribes with (VITE_WEB_PUSH_PUBLIC_KEY). */
  readonly publicKey: string
  readonly signingKey: CryptoKey
  /** mailto: or https: contact the push services can use to reach the sender. */
  readonly subject: string
}

export async function importVapidKeys(publicKey: string, privateKey: string, subject: string): Promise<VapidKeys> {
  if (!/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) {
    throw new Error('The VAPID subject must be a mailto: or https: address.')
  }
  return { publicKey, signingKey: await importP256PrivateKey(privateKey, publicKey, 'ECDSA'), subject }
}

/** The VAPID Authorization header value for one endpoint (RFC 8292): a short-lived ES256 token for the push service's origin. */
export async function vapidAuthorization(endpoint: string, keys: VapidKeys, now: Date): Promise<string> {
  const header = bytesToBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = bytesToBase64Url(encoder.encode(JSON.stringify({
    aud: new URL(endpoint).origin, exp: Math.floor(now.getTime() / 1000) + 12 * 60 * 60, sub: keys.subject,
  })))
  const unsigned = `${header}.${claims}`
  // Web Crypto returns ECDSA signatures as raw r || s (64 bytes), which is the form JWS ES256 needs.
  const signature = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.signingKey, encoder.encode(unsigned)))
  return `vapid t=${unsigned}.${bytesToBase64Url(signature)}, k=${keys.publicKey}`
}

export interface WebPushSubscription {
  readonly endpoint: string
  readonly p256dh: string
  readonly authSecret: string
}

export interface WebPushRequest {
  readonly url: string
  readonly init: { readonly method: 'POST'; readonly headers: Record<string, string>; readonly body: Bytes }
}

export async function buildWebPushRequest(subscription: WebPushSubscription, payload: string, keys: VapidKeys, ttlSeconds: number,
  now: Date): Promise<WebPushRequest> {
  if (!isAllowedWebPushEndpoint(subscription.endpoint)) {
    throw new Error('Not a browser push service.')
  }
  const body = await encryptWebPushPayload(encoder.encode(payload), subscription.p256dh, subscription.authSecret)
  return {
    url: subscription.endpoint,
    init: {
      method: 'POST',
      headers: {
        Authorization: await vapidAuthorization(subscription.endpoint, keys, now),
        'Content-Encoding': 'aes128gcm',
        'Content-Type': 'application/octet-stream',
        TTL: String(Math.max(0, Math.floor(ttlSeconds))),
        // Delivered at once, also to a phone browser that is idle.
        Urgency: 'high',
      },
      body,
    },
  }
}

/** 404 and 410 mean the browser dropped the subscription (unsubscribed, cleared data, permission removed). */
export function webPushOutcome(status: number): 'sent' | 'gone' | 'failed' {
  if (status >= 200 && status < 300) {
    return 'sent'
  }
  return status === 404 || status === 410 ? 'gone' : 'failed'
}
