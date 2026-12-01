import { createB2cApi, type B2cSupabaseClient } from '@washlink/shared'
import { getSupabaseClient } from '../supabase/supabaseClient'
import type { WebPushApi } from './browserPush'

/** Saves and removes this browser's subscription through the two database functions (the caller's own rows only). */
export function createBrowserPushApi(): WebPushApi {
  // Created on first use, so building the object never touches the Supabase client.
  const api = (): ReturnType<typeof createB2cApi> => createB2cApi(getSupabaseClient() as unknown as B2cSupabaseClient)
  return {
    registerWebPushSubscription: (subscription) => api().registerWebPushSubscription(subscription),
    removeWebPushSubscription: (endpoint) => api().removeWebPushSubscription(endpoint),
  }
}
