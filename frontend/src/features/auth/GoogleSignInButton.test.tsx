import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { GoogleSignInButton } from './GoogleSignInButton'

describe('Continue with Google', () => {
  it('shows the Google logo and the label', () => {
    const { container } = render(<GoogleSignInButton isRedirecting={false} onPress={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Continue with Google' })).toBeEnabled()
    expect(container.querySelectorAll('svg path')).toHaveLength(4)
  })

  it('starts the sign-in on click', async () => {
    const onPress = vi.fn()
    render(<GoogleSignInButton isRedirecting={false} onPress={onPress} />)
    await userEvent.click(screen.getByRole('button', { name: 'Continue with Google' }))
    expect(onPress).toHaveBeenCalledTimes(1)
  })

  it('is busy and ignores clicks while the page is on its way to Google', async () => {
    const onPress = vi.fn()
    render(<GoogleSignInButton isRedirecting onPress={onPress} />)
    const button = screen.getByRole('button', { name: 'Opening Google…' })
    expect(button).toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    await userEvent.click(button)
    expect(onPress).not.toHaveBeenCalled()
  })
})
