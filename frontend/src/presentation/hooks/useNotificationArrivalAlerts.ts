import { useEffect, useRef } from 'react'
import type { InboxNotification } from '../../domain/models/AppNotification'
import { applicationToast } from '../design/ui'
import { notificationArrivalAlert } from '../utilities/notificationArrivalAlert'
import { createEmptyAudioContextHolder, playShortNotificationChime } from '../utilities/notificationSound'

interface NotificationArrivalInput {
  readonly isLoadingNotifications: boolean
  readonly unreadCount: number
  readonly notifications: readonly InboxNotification[]
  readonly reloadNotifications: () => Promise<void>
}

/** The service worker posts this to open pages when a browser alert arrives (frontend/public/sw.js). */
export const pushArrivedMessageType = 'washlink:push'

/**
 * While the page is open and on screen: a short sound and a toast when a new notification arrives. A browser alert that
 * arrives meanwhile makes the inbox refresh at once instead of at the next poll (the service worker shows that alert
 * without sound while the page is on screen, so it is heard once).
 */
export function useNotificationArrivalAlerts(inbox: NotificationArrivalInput): void {
  const previousUnreadCountReference = useRef<number | null>(null)
  const seenIdentifiersReference = useRef<Set<string>>(new Set())
  const audioContextHolderReference = useRef(createEmptyAudioContextHolder())

  useEffect(() => {
    if (inbox.isLoadingNotifications) {
      return
    }
    const alert = notificationArrivalAlert(previousUnreadCountReference.current, inbox.unreadCount, inbox.notifications,
      seenIdentifiersReference.current)
    previousUnreadCountReference.current = inbox.unreadCount
    for (const notification of inbox.notifications) {
      seenIdentifiersReference.current.add(notification.identifier)
    }
    if (alert === null || document.visibilityState !== 'visible') {
      return
    }
    try {
      playShortNotificationChime(audioContextHolderReference.current)
    } catch {
      // No audio in this browser: the toast still shows.
    }
    applicationToast.info(alert.title, { description: alert.body })
  }, [inbox.isLoadingNotifications, inbox.unreadCount, inbox.notifications])

  const { reloadNotifications } = inbox
  useEffect(() => {
    if (!('serviceWorker' in navigator)) {
      return
    }
    const serviceWorker = navigator.serviceWorker
    const onMessage = (event: MessageEvent<unknown>): void => {
      if ((event.data as { readonly type?: unknown } | null)?.type === pushArrivedMessageType) {
        void reloadNotifications()
      }
    }
    serviceWorker.addEventListener('message', onMessage)
    return (): void => { serviceWorker.removeEventListener('message', onMessage) }
  }, [reloadNotifications])
}
