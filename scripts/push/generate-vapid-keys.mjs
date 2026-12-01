#!/usr/bin/env node
// Makes a new VAPID key pair for browser alerts (Web Push), locally, with Node's Web Crypto. Nothing is sent anywhere and
// nothing is written to disk: the keys are printed once. See docs/b2c/PUSH_NOTIFICATIONS.md.
//
//   node scripts/push/generate-vapid-keys.mjs
//
// The PUBLIC key goes into the website build (VITE_WEB_PUSH_PUBLIC_KEY) and the Edge Function (WEB_PUSH_VAPID_PUBLIC_KEY).
// The PRIVATE key goes ONLY into the Supabase Edge Function secrets (WEB_PUSH_VAPID_PRIVATE_KEY). Never put it in frontend/,
// mobile/, a .env file that is committed, or a chat. Changing the pair later means every browser has to turn alerts on again.

const toBase64Url = (bytes) => Buffer.from(bytes).toString('base64url')

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
const publicKey = toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
const { d: privateKey } = await crypto.subtle.exportKey('jwk', pair.privateKey)

if (!/^B[A-Za-z0-9_-]{86}$/.test(publicKey) || !/^[A-Za-z0-9_-]{43}$/.test(privateKey ?? '')) {
  console.error('generate-vapid-keys: unexpected key format')
  process.exit(1)
}

console.log(`WEB_PUSH_VAPID_PUBLIC_KEY=${publicKey}`)
console.log(`WEB_PUSH_VAPID_PRIVATE_KEY=${privateKey}`)
console.log('')
console.log('Public key: website build (VITE_WEB_PUSH_PUBLIC_KEY) and Supabase secret WEB_PUSH_VAPID_PUBLIC_KEY.')
console.log('Private key: Supabase secret WEB_PUSH_VAPID_PRIVATE_KEY only. Keep it out of the repository.')
