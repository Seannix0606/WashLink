import type { ReactElement } from 'react'
import { BellRing } from 'lucide-react'
import type { BrowserPushStatus } from '../../../infrastructure/push/browserPush'
import { Button } from '../../design/ui'

export interface BrowserAlertsCardProps {
  readonly status: BrowserPushStatus
  readonly isBusy: boolean
  readonly onTurnOn: () => void
  readonly onTurnOff: () => void
}

const explanation = 'Hear about new jobs, your washer’s progress, messages and cancellations even when WashLink is closed.'

function message(status: BrowserPushStatus): string {
  switch (status) {
    case 'on':
      return 'Alerts are on for this browser. You’ll get them even when WashLink is closed.'
    case 'off':
      return explanation
    case 'blocked':
      return 'Alerts are blocked for this site. Allow notifications for WashLink in your browser’s site settings, then reload the page.'
    case 'needs-home-screen':
      return 'On iPhone and iPad, alerts work once WashLink is on your Home Screen: tap Share, then Add to Home Screen, and open WashLink from there.'
    case 'unsupported':
      return 'This browser can’t show WashLink alerts when the site is closed. You’ll still hear a sound while it’s open.'
    case 'not-configured':
      return ''
  }
}

/** Browser alerts for this account: what this browser allows, and the person's own on and off switch. */
export function BrowserAlertsCard({ status, isBusy, onTurnOn, onTurnOff }: BrowserAlertsCardProps): ReactElement | null {
  if (status === 'not-configured') {
    return null
  }
  return (
    <section
      aria-label="Browser alerts"
      className="space-y-2 rounded-[var(--radius-control)] border border-[var(--color-card-border)] p-3"
    >
      <p className="flex items-start gap-2 text-sm text-[var(--color-ink-700)]">
        <BellRing className="mt-0.5 h-4 w-4 shrink-0 text-[var(--color-brand-600)]" aria-hidden="true" />
        <span>{message(status)}</span>
      </p>
      {status === 'off' ? (
        <Button size="sm" variant="primary" isFullWidth isLoading={isBusy} disabled={isBusy} onClick={onTurnOn}>
          Turn on alerts
        </Button>
      ) : null}
      {status === 'on' ? (
        <Button size="sm" variant="ghost" isFullWidth isLoading={isBusy} disabled={isBusy} onClick={onTurnOff}>
          Turn off alerts in this browser
        </Button>
      ) : null}
    </section>
  )
}
