import type { ReactElement } from 'react'
import { useState } from 'react'
import { createPortal } from 'react-dom'
import type { NotificationService } from '../../../application/services/NotificationService'
import { useBrowserPush } from '../../hooks/useBrowserPush'
import { useNotificationArrivalAlerts } from '../../hooks/useNotificationArrivalAlerts'
import { useNotifications } from '../../hooks/useNotifications'
import { NotificationBell } from './NotificationBell'
import { NotificationPanel } from './NotificationPanel'

interface NotificationCenterProps {
  readonly notificationService: NotificationService
  /** The signed-in account; null stops polling and hides every notification. */
  readonly recipientIdentifier: string | null
  /** PUSH-1: the account, when its role gets booking alerts (customers and washers); null hides the browser alerts card. */
  readonly browserAlertsAccountIdentifier?: string | null
}

/**
 * Bell with unread count plus the notification drawer, for every signed-in role. A new notification plays a short sound and
 * shows a toast while the page is on screen; customers and washers can also turn on alerts for when the site is closed.
 */
export function NotificationCenter({
  notificationService,
  recipientIdentifier,
  browserAlertsAccountIdentifier = null,
}: NotificationCenterProps): ReactElement | null {
  const notificationInbox = useNotifications(notificationService, recipientIdentifier)
  const [isPanelOpen, setIsPanelOpen] = useState<boolean>(false)
  useNotificationArrivalAlerts(notificationInbox)
  const browserPush = useBrowserPush(browserAlertsAccountIdentifier)

  if (recipientIdentifier === null) {
    return null
  }

  return (
    <>
      <NotificationBell
        unreadCount={notificationInbox.unreadCount}
        isPanelOpen={isPanelOpen}
        onOpenRequested={(): void => {
          setIsPanelOpen(true)
        }}
      />
      {createPortal(
        <NotificationPanel
          isOpen={isPanelOpen}
          notifications={notificationInbox.notifications}
          unreadCount={notificationInbox.unreadCount}
          isLoadingNotifications={notificationInbox.isLoadingNotifications}
          notificationsErrorMessage={notificationInbox.notificationsErrorMessage}
          isMarkingAllRead={notificationInbox.isMarkingAllRead}
          onClose={(): void => {
            setIsPanelOpen(false)
          }}
          onRetry={(): void => {
            void notificationInbox.reloadNotifications()
          }}
          onMarkReadRequested={(notificationIdentifier): void => {
            void notificationInbox.markRead(notificationIdentifier)
          }}
          onMarkAllReadRequested={(): void => {
            void notificationInbox.markAllRead()
          }}
          browserAlerts={browserPush.status === null ? undefined : {
            status: browserPush.status,
            isBusy: browserPush.isBusy,
            onTurnOn: (): void => { void browserPush.turnOn() },
            onTurnOff: (): void => { void browserPush.turnOff() },
          }}
          inboxPaging={{
            loadedNotificationCount: notificationInbox.loadedNotificationCount,
            isUnreadOnly: notificationInbox.isUnreadOnly,
            areaFilter: notificationInbox.areaFilter,
            hasOlderNotifications: notificationInbox.hasOlderNotifications,
            isLoadingOlder: notificationInbox.isLoadingOlder,
            loadOlderErrorMessage: notificationInbox.loadOlderErrorMessage,
            onUnreadOnlyChange: notificationInbox.setUnreadOnly,
            onAreaFilterChange: notificationInbox.setAreaFilter,
            onLoadOlderRequested: (): void => {
              void notificationInbox.loadOlderNotifications()
            },
          }}
        />,
        // Rendered at body level: the sticky top bar uses backdrop-blur, which would clip a fixed drawer.
        document.body,
      )}
    </>
  )
}
