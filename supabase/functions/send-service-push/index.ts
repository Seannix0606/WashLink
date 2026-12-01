// Sends phone (Expo) and browser (Web Push) alerts for a new notification. NOT DEPLOYED AND NEVER RUN against Expo or a
// browser push service: that needs a deployed function, real devices and real keys. See docs/b2c/PUSH_NOTIFICATIONS.md.
//
// Called by the database trigger notifications_queue_push (pg_net) for push categories only, with the shared secret in
// x-webhook-secret. The service role key and the VAPID private key exist only here, as Supabase secrets; never in the web or
// mobile apps. Recipients come from the notification row the database wrote, so a person only ever gets their own alerts.
import { createClient } from 'npm:@supabase/supabase-js@2'

import { buildExpoMessages, buildWebPushPayload, parsePushRecord, pushPresentationFor, pushTtlSeconds, staleExpoTokens } from './pushMessages.ts'
import { secretsMatch } from './secretsMatch.ts'
import { buildWebPushRequest, importVapidKeys, isAllowedWebPushEndpoint, type VapidKeys, webPushOutcome } from './webPush.ts'

const EXPO_PUSH_URL = 'https://exp.host/--/api/v2/push/send'
const REQUEST_TIMEOUT_MILLISECONDS = 8000

interface DeliveryCount {
  sent: number
  removed: number
  failed: number
}

async function vapidKeysFromSecrets(): Promise<VapidKeys | null> {
  const publicKey = Deno.env.get('WEB_PUSH_VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('WEB_PUSH_VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('WEB_PUSH_VAPID_SUBJECT')
  if (!publicKey || !privateKey || !subject) {
    return null
  }
  try {
    return await importVapidKeys(publicKey, privateKey, subject)
  } catch {
    console.error('send-service-push: the VAPID secrets are malformed; browser push is off')
    return null
  }
}

Deno.serve(async (request) => {
  if (!secretsMatch(request.headers.get('x-webhook-secret'), Deno.env.get('PUSH_WEBHOOK_SECRET'))) {
    return new Response('Forbidden', { status: 403 })
  }
  const record = parsePushRecord(await request.json().catch(() => null))
  const presentation = record === null ? null : pushPresentationFor(record.category)
  if (record === null || presentation === null) {
    return new Response('Ignored', { status: 200 })
  }
  const now = new Date()
  const ttlSeconds = pushTtlSeconds(record, presentation, now)
  if (ttlSeconds === null) {
    return new Response('Expired', { status: 200 })
  }

  const admin = createClient(Deno.env.get('SUPABASE_URL') ?? '', Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '', {
    auth: { persistSession: false },
  })
  const [devices, browsers] = await Promise.all([
    admin.from('device_push_tokens').select('token').eq('profile_id', record.recipientId),
    admin.from('web_push_subscriptions').select('endpoint, p256dh, auth_secret').eq('profile_id', record.recipientId),
  ])
  if (devices.error || browsers.error) {
    return new Response('Could not read devices', { status: 500 })
  }

  const phone: DeliveryCount = { sent: 0, removed: 0, failed: 0 }
  const web: DeliveryCount = { sent: 0, removed: 0, failed: 0 }

  const sendToPhones = async (): Promise<void> => {
    const tokens = (devices.data ?? []).map(({ token }) => token as string)
    if (tokens.length === 0) {
      return
    }
    const accessToken = Deno.env.get('EXPO_ACCESS_TOKEN')
    try {
      const response = await fetch(EXPO_PUSH_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}) },
        body: JSON.stringify(buildExpoMessages(tokens, record, presentation, ttlSeconds)),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
      })
      if (!response.ok) {
        phone.failed = tokens.length
        return
      }
      // Stop sending to phones that have uninstalled the app.
      const stale = staleExpoTokens(tokens, await response.json())
      if (stale.length > 0) {
        await admin.from('device_push_tokens').delete().in('token', stale)
      }
      phone.removed = stale.length
      phone.sent = tokens.length - stale.length
    } catch {
      phone.failed = tokens.length
    }
  }

  const sendToBrowsers = async (): Promise<void> => {
    const subscriptions = (browsers.data ?? []).map((row) => ({
      endpoint: row.endpoint as string, p256dh: row.p256dh as string, authSecret: row.auth_secret as string,
    })).filter((subscription) => isAllowedWebPushEndpoint(subscription.endpoint))
    if (subscriptions.length === 0) {
      return
    }
    const keys = await vapidKeysFromSecrets()
    if (keys === null) {
      web.failed = subscriptions.length
      return
    }
    const payload = buildWebPushPayload(record, presentation)
    const gone: string[] = []
    await Promise.all(subscriptions.map(async (subscription) => {
      try {
        const { url, init } = await buildWebPushRequest(subscription, payload, keys, ttlSeconds, now)
        const response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS) })
        await response.body?.cancel()
        const outcome = webPushOutcome(response.status)
        if (outcome === 'gone') {
          gone.push(subscription.endpoint)
        }
        web[outcome === 'sent' ? 'sent' : outcome === 'gone' ? 'removed' : 'failed'] += 1
      } catch {
        web.failed += 1
      }
    }))
    // Stop sending to browsers that unsubscribed or took back their permission.
    if (gone.length > 0) {
      await admin.from('web_push_subscriptions').delete().in('endpoint', gone)
    }
  }

  await Promise.all([sendToPhones(), sendToBrowsers()])
  // Counts only: no token, endpoint or text. pg_net keeps this response for a few hours (net._http_response).
  return Response.json({ phone, web }, { status: 200 })
})
