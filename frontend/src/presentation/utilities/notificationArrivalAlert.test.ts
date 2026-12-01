import { describe, expect, it } from 'vitest'
import type { AppNotification } from '../../domain/models/AppNotification'
import { notificationArrivalAlert } from './notificationArrivalAlert'

function notification(identifier: string, isRead = false): AppNotification {
  return { identifier, category: 'service_booking.update', title: `Title ${identifier}`, body: `Body ${identifier}`, createdAt: '2026-11-30T08:00:00Z', isRead }
}

describe('notification arrival alert', () => {
  it('stays quiet on the first load', () => {
    expect(notificationArrivalAlert(null, 3, [notification('a')], new Set())).toBeNull()
  })

  it('stays quiet when nothing new arrived or something was read', () => {
    expect(notificationArrivalAlert(2, 2, [notification('a')], new Set())).toBeNull()
    expect(notificationArrivalAlert(2, 1, [notification('a')], new Set())).toBeNull()
  })

  it('names the newest unread notification not seen before', () => {
    const list = [notification('read', true), notification('new'), notification('seen')]
    expect(notificationArrivalAlert(1, 2, list, new Set(['seen']))).toEqual({ title: 'Title new', body: 'Body new' })
  })

  it('still alerts when the new one is filtered out of the list', () => {
    expect(notificationArrivalAlert(0, 1, [notification('seen')], new Set(['seen']))).toEqual({ title: 'New notification', body: 'Open the bell to see it.' })
    expect(notificationArrivalAlert(0, 3, [], new Set())).toEqual({ title: '3 new notifications', body: 'Open the bell to see it.' })
  })
})
