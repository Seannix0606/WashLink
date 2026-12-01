// Push settings shared with the server: the Android notification channels and the screens a notification may open. Plain
// data, no Expo import, so a frontend test (frontend/src/features/b2c/pushMessages.test.ts) can check that every channelId and
// route the server sends (supabase/functions/send-service-push/pushMessages.ts) exists here.
//
// Android fixes a channel's sound, vibration and importance the first time the app creates it; after that only the person
// can change them, in the phone's settings. To change one of these for everyone, give it a new id and retire the old one.

export type PushChannelImportance = 'max' | 'high'

export interface PushChannel {
  readonly id: string
  readonly name: string
  readonly description: string
  /** 'max' and 'high' both make a sound and show a heads-up banner, also on a locked screen. */
  readonly importance: PushChannelImportance
  /** Milliseconds: wait, vibrate, pause, vibrate... */
  readonly vibrationPattern: readonly number[]
}

export const pushChannels: readonly PushChannel[] = [
  {
    id: 'booking-requests',
    name: 'New job requests',
    description: 'A customer near you needs a wash. Answer quickly: the request closes after a few minutes.',
    importance: 'max',
    vibrationPattern: [0, 500, 250, 500],
  },
  {
    id: 'booking-updates',
    name: 'Booking updates',
    description: 'Your washer accepted, is on the way or has arrived, the wash is done, or a booking was cancelled.',
    importance: 'high',
    vibrationPattern: [0, 300, 150, 300],
  },
  {
    id: 'messages',
    name: 'Messages',
    description: 'A new chat message about one of your bookings.',
    importance: 'high',
    vibrationPattern: [0, 200, 100, 200],
  },
]

/** Created by earlier builds without a sound or vibration setting. Deleted so it no longer shows in the phone's settings. */
export const retiredPushChannelIds: readonly string[] = ['bookings']

/** Only these screens can be opened from a notification, whatever its payload says. */
export const allowedNotificationRoutes = ['/', '/customer/bookings', '/worker'] as const

export type NotificationRoute = (typeof allowedNotificationRoutes)[number]
