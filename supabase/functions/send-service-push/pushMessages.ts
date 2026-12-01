// What a push looks like for each notification category, and the Expo messages built from it. No Deno or network code here,
// so it also runs under Vitest (frontend/src/features/b2c/pushMessages.test.ts).
//
// The database decides WHETHER a notification pushes (notification_categories.external_delivery = 'push'); this file decides
// HOW. A category the database pushes but this file doesn't know is not sent.

/** The notification row the database trigger sends (supabase/migrations/2026_11_30_psh_push_delivery.sql). */
export interface PushNotificationRecord {
  readonly id: string
  readonly recipientId: string
  readonly category: string
  readonly title: string
  readonly body: string
  readonly subjectId: string | null
  /** A job offer's expiry; null for everything else. */
  readonly expiresAt: Date | null
}

/** Screens the phone app may open from a notification. The app checks this list again (mobile/src/push/pushNotifications.ts). */
export type PushRoute = '/' | '/worker' | '/customer/bookings'

export interface PushPresentation {
  /** Android notification channel; must exist in mobile/src/push/pushChannels.ts. */
  readonly channelId: 'booking-requests' | 'booking-updates' | 'messages'
  readonly route: PushRoute
  /** How long a push service may hold the message for a phone or browser that is offline or asleep. */
  readonly maxTtlSeconds: number
  /** Browser notification stays on screen until the person acts on it. */
  readonly requiresInteraction: boolean
}

const sixHours = 6 * 60 * 60

const presentations: Readonly<Record<string, PushPresentation>> = {
  // A washer has a few minutes to answer an offer; an offer that has lapsed is never delivered.
  'service_booking.request': { channelId: 'booking-requests', route: '/worker', maxTtlSeconds: 60 * 60, requiresInteraction: true },
  'service_booking.update': { channelId: 'booking-updates', route: '/', maxTtlSeconds: sixHours, requiresInteraction: false },
  'service_booking.message': { channelId: 'messages', route: '/', maxTtlSeconds: sixHours, requiresInteraction: false },
}

export function pushPresentationFor(category: string): PushPresentation | null {
  return Object.hasOwn(presentations, category) ? presentations[category] : null
}

export const pushedCategories: readonly string[] = Object.keys(presentations)

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function text(value: unknown, maxLength: number): string | null {
  return typeof value === 'string' && value.length > 0 && value.length <= maxLength ? value : null
}

/** Reads the trigger's body: `{ record: { id, recipient_id, category, title, body, subject_id, expires_at, ... } }`. */
export function parsePushRecord(payload: unknown): PushNotificationRecord | null {
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const record = (payload as { record?: unknown }).record
  if (typeof record !== 'object' || record === null) {
    return null
  }
  const row = record as Record<string, unknown>
  const id = text(row.id, 36)
  const recipientId = text(row.recipient_id, 36)
  const category = text(row.category, 64)
  const title = text(row.title, 120)
  const body = text(row.body, 400)
  if (id === null || recipientId === null || category === null || title === null || body === null
      || !uuidPattern.test(id) || !uuidPattern.test(recipientId)) {
    return null
  }
  const subjectId = typeof row.subject_id === 'string' && uuidPattern.test(row.subject_id) ? row.subject_id : null
  const expiresAt = typeof row.expires_at === 'string' ? new Date(row.expires_at) : null
  return {
    id, recipientId, category, title, body, subjectId,
    expiresAt: expiresAt !== null && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
  }
}

/** Seconds a push may wait for delivery, or null when it should not be sent at all (the job offer has already lapsed). */
export function pushTtlSeconds(record: PushNotificationRecord, presentation: PushPresentation, now: Date): number | null {
  if (record.expiresAt === null) {
    return presentation.maxTtlSeconds
  }
  const secondsLeft = Math.floor((record.expiresAt.getTime() - now.getTime()) / 1000)
  return secondsLeft <= 0 ? null : Math.min(secondsLeft, presentation.maxTtlSeconds)
}

/** One alert per booking and kind: a newer update for the same booking replaces the older one on the screen. */
export function pushTag(record: PushNotificationRecord): string {
  return `${record.category}:${record.subjectId ?? record.id}`
}

export interface ExpoPushMessage {
  readonly to: string
  readonly title: string
  readonly body: string
  /** iOS plays the default sound; on Android the channel decides the sound. */
  readonly sound: 'default'
  /** 'high' makes Android deliver at once, even to a phone that is locked and idle (Doze). */
  readonly priority: 'high'
  readonly channelId: PushPresentation['channelId']
  readonly ttl: number
  readonly data: { readonly route: PushRoute; readonly category: string }
}

export function buildExpoMessages(tokens: readonly string[], record: PushNotificationRecord, presentation: PushPresentation,
  ttlSeconds: number): ExpoPushMessage[] {
  return tokens.map((token) => ({
    to: token, title: record.title, body: record.body, sound: 'default', priority: 'high', channelId: presentation.channelId,
    ttl: ttlSeconds, data: { route: presentation.route, category: record.category },
  }))
}

interface ExpoTicket {
  readonly status?: unknown
  readonly details?: { readonly error?: unknown } | null
}

/** Tokens Expo says no longer reach a phone (app uninstalled or notifications reset), matched by position. */
export function staleExpoTokens(tokens: readonly string[], response: unknown): string[] {
  const tickets = (response as { data?: unknown } | null)?.data
  if (!Array.isArray(tickets)) {
    return []
  }
  return (tickets as readonly ExpoTicket[]).flatMap((ticket, index) =>
    index < tokens.length && ticket.status === 'error' && ticket.details?.error === 'DeviceNotRegistered' ? [tokens[index]] : [])
}

/** The JSON the service worker shows (frontend/public/sw.js). It never names a URL: the worker always opens WashLink itself. */
export function buildWebPushPayload(record: PushNotificationRecord, presentation: PushPresentation): string {
  return JSON.stringify({
    title: record.title, body: record.body, tag: pushTag(record), category: record.category,
    requireInteraction: presentation.requiresInteraction,
  })
}
