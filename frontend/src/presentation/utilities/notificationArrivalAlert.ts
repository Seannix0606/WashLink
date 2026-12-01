import type { AppNotification } from '../../domain/models/AppNotification'

export interface NotificationArrivalAlert {
  readonly title: string
  readonly body: string
}

/**
 * What a refresh of the inbox brought in, for the in-app sound and toast. Null on the first load (nothing is "new" yet),
 * when the unread count did not go up, or when it went down (something was read). Otherwise the newest unread notification
 * not seen before; `notifications` is newest first.
 */
export function notificationArrivalAlert(
  previousUnreadCount: number | null,
  unreadCount: number,
  notifications: readonly AppNotification[],
  seenIdentifiers: ReadonlySet<string>,
): NotificationArrivalAlert | null {
  if (previousUnreadCount === null || unreadCount <= previousUnreadCount) {
    return null
  }
  const newest = notifications.find((notification) => !notification.isRead && !seenIdentifiers.has(notification.identifier))
  if (newest !== undefined) {
    return { title: newest.title, body: newest.body }
  }
  // Filtered out of the loaded list (another area, say): still worth a sound.
  const arrived = unreadCount - previousUnreadCount
  return { title: arrived === 1 ? 'New notification' : `${String(arrived)} new notifications`, body: 'Open the bell to see it.' }
}
