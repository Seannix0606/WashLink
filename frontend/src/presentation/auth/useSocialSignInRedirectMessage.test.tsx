import { StrictMode, type ReactElement } from 'react'
import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SOCIAL_SIGN_IN_MESSAGES } from '@washlink/shared'
import { captureSocialSignInRedirect } from '../../application/session/socialSignInRedirect'
import { ApplicationToaster } from '../design/ui'
import { useSocialSignInRedirectMessage } from './useSocialSignInRedirectMessage'

function Content(): ReactElement {
  useSocialSignInRedirectMessage()
  return <p>WashLink</p>
}

describe('the message after a failed Google sign-in', () => {
  // The app renders its content before the toaster, as App does; a toast sent in the first render would be lost.
  it('reaches a toaster rendered after the content, once, even with React development double-start', async () => {
    captureSocialSignInRedirect(
      { href: 'https://washlink.example/?error=access_denied&error_code=access_denied' } as Location,
      { state: null, replaceState: vi.fn() } as unknown as History,
    )
    render(
      <StrictMode>
        <Content />
        <ApplicationToaster />
      </StrictMode>,
    )
    expect(await screen.findByText(SOCIAL_SIGN_IN_MESSAGES.cancelled)).toBeInTheDocument()
    expect(screen.getAllByText(SOCIAL_SIGN_IN_MESSAGES.cancelled)).toHaveLength(1)
  })
})
