import { useCallback, useEffect, useMemo, useState } from 'react'
import {
  browserPushEnvironment,
  readBrowserPushStatus,
  refreshBrowserPush,
  turnOffBrowserPush,
  turnOnBrowserPush,
  type BrowserPushEnvironment,
  type BrowserPushStatus,
  type WebPushApi,
} from '../../infrastructure/push/browserPush'
import { createBrowserPushApi } from '../../infrastructure/push/browserPushApi'
import { applicationToast } from '../design/ui'

export interface UseBrowserPushResult {
  /** null while checking, or when this account gets no browser alerts. */
  readonly status: BrowserPushStatus | null
  readonly isBusy: boolean
  readonly turnOn: () => Promise<void>
  readonly turnOff: () => Promise<void>
}

export interface BrowserPushDependencies {
  readonly environment: BrowserPushEnvironment
  readonly api: WebPushApi
  readonly publicKey: string | undefined
}

function defaultDependencies(): BrowserPushDependencies {
  return {
    environment: browserPushEnvironment(),
    api: createBrowserPushApi(),
    publicKey: import.meta.env.VITE_WEB_PUSH_PUBLIC_KEY,
  }
}

/**
 * Browser alerts for one account. Pass `null` for an account that gets none (signed out, or a role with no push events).
 * Checking never prompts: the permission prompt only follows the person's click on "Turn on".
 */
export function useBrowserPush(accountIdentifier: string | null, dependencies?: BrowserPushDependencies): UseBrowserPushResult {
  const { environment, api, publicKey } = useMemo(() => dependencies ?? defaultDependencies(), [dependencies])
  // Kept with the account it belongs to, so another account's status is never shown.
  const [checked, setChecked] = useState<{ readonly account: string; readonly status: BrowserPushStatus } | null>(null)
  const [isBusy, setIsBusy] = useState<boolean>(false)

  useEffect(() => {
    if (accountIdentifier === null) {
      return
    }
    let isCurrent = true
    // Re-save this browser for its account (or drop another account's leftover), then show where things stand.
    void refreshBrowserPush(environment, api, publicKey, accountIdentifier)
      .catch(() => undefined)
      .then(() => readBrowserPushStatus(environment, publicKey, accountIdentifier))
      .catch((): BrowserPushStatus => 'off')
      .then((current) => {
        if (isCurrent) {
          setChecked({ account: accountIdentifier, status: current })
        }
      })
    return (): void => { isCurrent = false }
  }, [accountIdentifier, environment, api, publicKey])

  const turnOn = useCallback(async (): Promise<void> => {
    if (accountIdentifier === null) {
      return
    }
    setIsBusy(true)
    try {
      const next = await turnOnBrowserPush(environment, api, publicKey, accountIdentifier)
      setChecked({ account: accountIdentifier, status: next })
      if (next === 'on') {
        applicationToast.success('Alerts are on for this browser.')
      }
    } catch {
      applicationToast.error('Could not turn on alerts in this browser. Try again.')
    } finally {
      setIsBusy(false)
    }
  }, [accountIdentifier, environment, api, publicKey])

  const turnOff = useCallback(async (): Promise<void> => {
    if (accountIdentifier === null) {
      return
    }
    setIsBusy(true)
    try {
      await turnOffBrowserPush(environment, api, 'turned-off')
      setChecked({ account: accountIdentifier, status: 'off' })
    } finally {
      setIsBusy(false)
    }
  }, [accountIdentifier, environment, api])

  const status = checked !== null && checked.account === accountIdentifier ? checked.status : null
  return { status, isBusy, turnOn, turnOff }
}
