import Constants from 'expo-constants'
import * as Device from 'expo-device'
import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'
import { api } from '../lib/api'
import { allowedNotificationRoutes, pushChannels, retiredPushChannelIds, type NotificationRoute, type PushChannel } from './pushSettings'

let registeredToken: string | null = null

export function routeFromNotification(data: unknown): NotificationRoute | null {
  const route = (data as { route?: unknown } | null)?.route
  return allowedNotificationRoutes.find((candidate) => candidate === route) ?? null
}

/** What Android is asked to create for one channel: the phone's default notification sound, vibration, heads-up banner. */
export function androidChannelInput(channel: PushChannel): Notifications.NotificationChannelInput {
  return {
    name: channel.name,
    description: channel.description,
    importance: channel.importance === 'max' ? Notifications.AndroidImportance.MAX : Notifications.AndroidImportance.HIGH,
    // No `sound` key: Expo then gives the channel the phone's default notification sound (a string would be read as the
    // name of a bundled sound file, and null as silent).
    enableVibrate: true,
    vibrationPattern: [...channel.vibrationPattern],
    showBadge: true,
  }
}

/**
 * Android 8+ plays a push's sound and vibration from its channel, so every channel must exist before the first push arrives
 * (and, on Android 13+, before the permission prompt).
 */
export async function setUpAndroidChannels(): Promise<void> {
  await Promise.all(retiredPushChannelIds.map((id) => Notifications.deleteNotificationChannelAsync(id).catch(() => undefined)))
  await Promise.all(pushChannels.map((channel) => Notifications.setNotificationChannelAsync(channel.id, androidChannelInput(channel))))
}

export type PushResult = 'registered' | 'denied' | 'unavailable'

/** Not yet proven on a real device: see docs/b2c/PUSH_NOTIFICATIONS.md. Sign-in still works if this returns anything but registered. */
export async function registerPush(): Promise<PushResult> {
  const projectId = (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId
  if (Platform.OS === 'web' || !Device.isDevice || !projectId) {
    return 'unavailable'
  }
  if (Platform.OS === 'android') {
    await setUpAndroidChannels()
  }
  const current = await Notifications.getPermissionsAsync()
  const permission = current.granted ? current : await Notifications.requestPermissionsAsync()
  if (!permission.granted) {
    return 'denied'
  }
  const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId })
  await api.registerPushToken(token, Platform.OS === 'ios' ? 'ios' : 'android')
  registeredToken = token
  return 'registered'
}

/** So a shared phone stops receiving this account's notifications after sign-out. */
export async function unregisterPush(): Promise<void> {
  if (registeredToken !== null) {
    await api.removePushToken(registeredToken).catch(() => undefined)
    registeredToken = null
  }
}
