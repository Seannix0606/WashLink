// PUSH-1: Android channels that sound and vibrate, created before the permission prompt; a refused permission only means no
// push. Expo's native modules are mocked, so this proves the mockCalls the app makes, not what a real phone does with them.
import { androidChannelInput, registerPush, routeFromNotification } from '../push/pushNotifications'
import { allowedNotificationRoutes, pushChannels, retiredPushChannelIds } from '../push/pushSettings'

// Names start with "mock" so jest.mock factories may use them.
const mockCalls: string[] = []
const mockChannels = new Map<string, Record<string, unknown>>()
let mockPermissionGranted = true
const mockRegisterPushToken = jest.fn((_token: string, _platform: string) => Promise.resolve())

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }))
jest.mock('expo-device', () => ({ isDevice: true }))
jest.mock('expo-constants', () => ({ expoConfig: { extra: { eas: { projectId: 'test-project-id' } } } }))
jest.mock('../lib/api', () => ({
  api: {
    registerPushToken: (token: string, platform: string) => mockRegisterPushToken(token, platform),
    removePushToken: () => Promise.resolve(),
  },
}))
jest.mock('expo-notifications', () => ({
  AndroidImportance: { MAX: 5, HIGH: 4, DEFAULT: 3 },
  deleteNotificationChannelAsync: (id: string) => { mockCalls.push(`delete:${id}`); return Promise.resolve() },
  setNotificationChannelAsync: (id: string, input: Record<string, unknown>) => {
    mockCalls.push(`channel:${id}`)
    mockChannels.set(id, input)
    return Promise.resolve(null)
  },
  getPermissionsAsync: () => { mockCalls.push('getPermissions'); return Promise.resolve({ granted: false }) },
  requestPermissionsAsync: () => { mockCalls.push('requestPermissions'); return Promise.resolve({ granted: mockPermissionGranted }) },
  getExpoPushTokenAsync: () => { mockCalls.push('getToken'); return Promise.resolve({ data: 'ExponentPushToken[pushSetupTest123]' }) },
}))

beforeEach(() => {
  mockCalls.length = 0
  mockChannels.clear()
  mockRegisterPushToken.mockClear()
  mockPermissionGranted = true
})

describe('android channels', () => {
  it('creates every channel before asking for permission, after retiring the old silent one', async () => {
    await expect(registerPush()).resolves.toBe('registered')
    const firstPermissionCall = mockCalls.indexOf('getPermissions')
    expect(mockCalls.slice(0, firstPermissionCall).sort()).toEqual(
      [...retiredPushChannelIds.map((id) => `delete:${id}`), ...pushChannels.map((channel) => `channel:${channel.id}`)].sort())
    expect(retiredPushChannelIds).toContain('bookings')
    expect(mockCalls.slice(firstPermissionCall)).toEqual(['getPermissions', 'requestPermissions', 'getToken'])
    expect(mockRegisterPushToken).toHaveBeenCalledWith('ExponentPushToken[pushSetupTest123]', 'android')
  })

  it('makes job requests the loudest, and every channel vibrate with the default sound', async () => {
    await registerPush()
    expect([...mockChannels.keys()].sort()).toEqual(['booking-requests', 'booking-updates', 'messages'])
    expect(mockChannels.get('booking-requests')?.importance).toBe(5)
    expect(mockChannels.get('booking-updates')?.importance).toBe(4)
    expect(mockChannels.get('messages')?.importance).toBe(4)
    for (const input of mockChannels.values()) {
      // No sound key means the phone's default notification sound; null would be silent and a string a bundled file.
      expect(input).not.toHaveProperty('sound')
      expect(input.enableVibrate).toBe(true)
      expect((input.vibrationPattern as number[]).length).toBeGreaterThan(1)
      expect(typeof input.name).toBe('string')
    }
  })

  it('builds the same input for a channel every time', () => {
    const [requests] = pushChannels
    expect(androidChannelInput(requests)).toEqual(androidChannelInput(requests))
    expect(androidChannelInput(requests).vibrationPattern).not.toBe(requests.vibrationPattern)
  })
})

describe('permission', () => {
  it('a refusal only means no push: no token is fetched or saved, and nothing throws', async () => {
    mockPermissionGranted = false
    await expect(registerPush()).resolves.toBe('denied')
    expect(mockCalls).not.toContain('getToken')
    expect(mockRegisterPushToken).not.toHaveBeenCalled()
  })
})

describe('routes', () => {
  it('opens the screens the server sends, and nothing else', () => {
    for (const route of allowedNotificationRoutes) {
      expect(routeFromNotification({ route })).toBe(route)
    }
    expect(routeFromNotification({ route: '/worker?x=1' })).toBeNull()
    expect(routeFromNotification({ route: 42 })).toBeNull()
    expect(routeFromNotification('not an object')).toBeNull()
  })
})
