import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  allowedNotificationRoutes,
  pushChannels,
} from '../../../../mobile/src/push/pushSettings.ts'
import {
  buildExpoMessages,
  buildWebPushPayload,
  parsePushRecord,
  pushedCategories,
  pushPresentationFor,
  pushTag,
  pushTtlSeconds,
  staleExpoTokens,
  type PushNotificationRecord,
} from '../../../../supabase/functions/send-service-push/pushMessages.ts'
import { webPushEndpointPattern } from '../../../../supabase/functions/send-service-push/webPush.ts'

// The Edge Function's message building (supabase/functions/send-service-push/pushMessages.ts), under Node. The function has
// never been deployed or run on Deno, and no phone or browser has received one of these messages.
const migration = readFileSync('../supabase/migrations/2026_11_30_psh_push_delivery.sql', 'utf8')
const bookingId = '6b0f7d0e-2a8c-4c55-9d3b-8f1d1e2a3b4c'

function record(overrides: Partial<PushNotificationRecord> = {}): PushNotificationRecord {
  return {
    id: '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b', recipientId: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', category: 'service_booking.update',
    title: 'Booking WL-abcdefgh', body: 'Your washer is on the way.', subjectId: bookingId, expiresAt: null, ...overrides,
  }
}

describe('which categories push', () => {
  it('knows exactly the three categories the migration turns on', () => {
    const turnedOn = /where category in \(([^)]*)\)\s+and external_delivery <> 'push'/.exec(migration)?.[1] ?? ''
    expect([...turnedOn.matchAll(/'([a-z_.]+)'/g)].map((match) => match[1]).sort()).toEqual([...pushedCategories].sort())
    expect([...pushedCategories].sort()).toEqual(['service_booking.message', 'service_booking.request', 'service_booking.update'])
  })

  it('sends nothing for a category it does not know, even one named like an object property', () => {
    expect(pushPresentationFor('service_booking.request_closed')).toBeNull()
    expect(pushPresentationFor('toString')).toBeNull()
    expect(pushPresentationFor('__proto__')).toBeNull()
  })

  it('uses only Android channels the app creates and screens the app may open', () => {
    const channelIds = pushChannels.map((channel) => channel.id)
    for (const category of pushedCategories) {
      const presentation = pushPresentationFor(category)
      expect(channelIds).toContain(presentation?.channelId)
      expect(allowedNotificationRoutes).toContain(presentation?.route)
    }
    expect(pushPresentationFor('service_booking.request')).toMatchObject({ channelId: 'booking-requests', route: '/worker', requiresInteraction: true })
  })

  it('checks browser endpoints with the same pattern as the database', () => {
    const databasePattern = /p_endpoint ~ '([^']+)'/.exec(migration)?.[1]
    expect(databasePattern).toBe(webPushEndpointPattern.source.replace(/\\\//g, '/'))
  })
})

describe('reading the trigger body', () => {
  const body = {
    record: {
      id: '1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b', recipient_id: '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d', category: 'service_booking.request',
      title: 'New booking request', body: 'A customer near your service area needs a wash. Open WashLink to respond.',
      subject_type: 'service_booking', subject_id: bookingId, created_at: '2026-11-30T08:00:00+00:00', expires_at: '2026-11-30T08:03:00+00:00',
    },
  }

  it('reads the row the database sends', () => {
    expect(parsePushRecord(body)).toEqual({
      id: body.record.id, recipientId: body.record.recipient_id, category: 'service_booking.request', title: 'New booking request',
      body: body.record.body, subjectId: bookingId, expiresAt: new Date('2026-11-30T08:03:00Z'),
    })
    expect(parsePushRecord({ record: { ...body.record, expires_at: null, subject_id: null } })).toMatchObject({ expiresAt: null, subjectId: null })
  })

  it('refuses anything malformed instead of sending it', () => {
    expect(parsePushRecord(null)).toBeNull()
    expect(parsePushRecord({})).toBeNull()
    expect(parsePushRecord({ record: { ...body.record, recipient_id: 'someone' } })).toBeNull()
    expect(parsePushRecord({ record: { ...body.record, title: '' } })).toBeNull()
    expect(parsePushRecord({ record: { ...body.record, body: 'x'.repeat(401) } })).toBeNull()
    expect(parsePushRecord({ record: { ...body.record, category: 7 } })).toBeNull()
    expect(parsePushRecord({ record: { ...body.record, expires_at: 'soon' } })).toMatchObject({ expiresAt: null })
  })
})

describe('how long a push may wait', () => {
  const now = new Date('2026-11-30T08:00:00Z')

  it('drops a job offer that has already lapsed, and never outlives the offer', () => {
    const presentation = pushPresentationFor('service_booking.request')
    if (presentation === null) {
      throw new Error('missing presentation')
    }
    expect(pushTtlSeconds(record({ category: 'service_booking.request', expiresAt: new Date('2026-11-30T08:03:00Z') }), presentation, now)).toBe(180)
    expect(pushTtlSeconds(record({ category: 'service_booking.request', expiresAt: new Date('2026-11-30T07:59:59Z') }), presentation, now)).toBeNull()
    expect(pushTtlSeconds(record({ category: 'service_booking.request', expiresAt: new Date('2026-12-02T08:00:00Z') }), presentation, now)).toBe(3600)
  })

  it('lets a booking update or message wait up to six hours for a phone that is off', () => {
    for (const category of ['service_booking.update', 'service_booking.message']) {
      const presentation = pushPresentationFor(category)
      if (presentation === null) {
        throw new Error('missing presentation')
      }
      expect(pushTtlSeconds(record({ category }), presentation, now)).toBe(6 * 60 * 60)
    }
  })
})

describe('Expo messages', () => {
  it('ask for sound, high priority and the right channel for each phone', () => {
    const presentation = pushPresentationFor('service_booking.message')
    if (presentation === null) {
      throw new Error('missing presentation')
    }
    const message = record({ category: 'service_booking.message', title: 'New message', body: 'Ana sent you a message about your Basic wash.' })
    expect(buildExpoMessages(['ExponentPushToken[a]', 'ExponentPushToken[b]'], message, presentation, 900)).toEqual([
      { to: 'ExponentPushToken[a]', title: 'New message', body: 'Ana sent you a message about your Basic wash.', sound: 'default', priority: 'high',
        channelId: 'messages', ttl: 900, data: { route: '/', category: 'service_booking.message' } },
      { to: 'ExponentPushToken[b]', title: 'New message', body: 'Ana sent you a message about your Basic wash.', sound: 'default', priority: 'high',
        channelId: 'messages', ttl: 900, data: { route: '/', category: 'service_booking.message' } },
    ])
  })

  it('removes only the phones Expo reports as no longer registered', () => {
    const tokens = ['ExponentPushToken[a]', 'ExponentPushToken[b]', 'ExponentPushToken[c]']
    expect(staleExpoTokens(tokens, { data: [
      { status: 'ok', id: '1' },
      { status: 'error', details: { error: 'DeviceNotRegistered' } },
      { status: 'error', details: { error: 'MessageRateExceeded' } },
    ] })).toEqual(['ExponentPushToken[b]'])
    expect(staleExpoTokens(tokens, { errors: [{ code: 'PUSH_TOO_MANY_EXPERIENCE_IDS' }] })).toEqual([])
    expect(staleExpoTokens(tokens, null)).toEqual([])
    expect(staleExpoTokens(['ExponentPushToken[a]'], { data: [{ status: 'ok' }, { status: 'error', details: { error: 'DeviceNotRegistered' } }] })).toEqual([])
  })
})

describe('browser payload', () => {
  it('carries the text and a per-booking tag, and never a link', () => {
    const presentation = pushPresentationFor('service_booking.request')
    if (presentation === null) {
      throw new Error('missing presentation')
    }
    const payload = JSON.parse(buildWebPushPayload(record({ category: 'service_booking.request', title: 'New booking request' }), presentation)) as Record<string, unknown>
    expect(payload).toEqual({
      title: 'New booking request', body: 'Your washer is on the way.', tag: `service_booking.request:${bookingId}`,
      category: 'service_booking.request', requireInteraction: true,
    })
    expect(pushTag(record({ subjectId: null }))).toBe('service_booking.update:1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b')
  })
})
