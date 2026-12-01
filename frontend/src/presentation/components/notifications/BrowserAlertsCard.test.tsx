import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { BrowserAlertsCard } from './BrowserAlertsCard'
import { NotificationPanel } from './NotificationPanel'

function card(status: Parameters<typeof BrowserAlertsCard>[0]['status']): { readonly onTurnOn: ReturnType<typeof vi.fn>; readonly onTurnOff: ReturnType<typeof vi.fn> } {
  const onTurnOn = vi.fn()
  const onTurnOff = vi.fn()
  render(<BrowserAlertsCard status={status} isBusy={false} onTurnOn={onTurnOn} onTurnOff={onTurnOff} />)
  return { onTurnOn, onTurnOff }
}

describe('browser alerts card (PUSH-1)', () => {
  it('offers to turn alerts on, and only on the person’s click', async () => {
    const { onTurnOn } = card('off')
    expect(onTurnOn).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Turn on alerts' }))
    expect(onTurnOn).toHaveBeenCalledTimes(1)
  })

  it('lets the person turn them off again', async () => {
    const { onTurnOff } = card('on')
    expect(screen.getByText(/Alerts are on for this browser/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Turn off alerts in this browser' }))
    expect(onTurnOff).toHaveBeenCalledTimes(1)
  })

  it('explains a block without offering a button that cannot work', () => {
    card('blocked')
    expect(screen.getByText(/blocked for this site/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('tells iPhone users to add WashLink to the Home Screen', () => {
    card('needs-home-screen')
    expect(screen.getByText(/Add to Home Screen/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows nothing when the site has no browser alerts set up', () => {
    card('not-configured')
    expect(screen.queryByRole('region', { name: 'Browser alerts' })).toBeNull()
  })

  it('replaces the in-app-only note in the notification panel', () => {
    const paging = {
      loadedNotificationCount: 0, isUnreadOnly: false, areaFilter: 'all' as const, hasOlderNotifications: false, isLoadingOlder: false,
      loadOlderErrorMessage: null, onUnreadOnlyChange: vi.fn(), onAreaFilterChange: vi.fn(), onLoadOlderRequested: vi.fn(),
    }
    const panel = {
      isOpen: true, notifications: [], unreadCount: 0, isLoadingNotifications: false, notificationsErrorMessage: null, isMarkingAllRead: false,
      onClose: vi.fn(), onRetry: vi.fn(), onMarkReadRequested: vi.fn(), onMarkAllReadRequested: vi.fn(), inboxPaging: paging,
    }
    const { rerender } = render(<NotificationPanel {...panel} browserAlerts={{ status: 'off', isBusy: false, onTurnOn: vi.fn(), onTurnOff: vi.fn() }} />)
    expect(screen.getByRole('button', { name: 'Turn on alerts' })).toBeInTheDocument()
    expect(screen.queryByText('Notifications appear here in the app only.')).toBeNull()

    rerender(<NotificationPanel {...panel} />)
    expect(screen.getByText('Notifications appear here in the app only.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Turn on alerts' })).toBeNull()
  })
})
