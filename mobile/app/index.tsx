import { Redirect } from 'expo-router'
import type { ReactElement } from 'react'
import { ActivityIndicator, View } from 'react-native'
import { useAuth } from '../src/lib/AuthProvider'
import { RedirectReplacingHistory } from '../src/lib/navigation'
import { Body, Button, colors, Screen } from '../src/ui'

export default function Index(): ReactElement {
  const { isLoading, session, role, isAccountSetupComplete, profileError, reloadProfile, signOut } = useAuth()
  if (isLoading) {
    return (
      <View accessibilityLabel="Loading" style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator size="large" color={colors.brand700} />
      </View>
    )
  }
  // Signing in or out starts a new history, so Back never returns to the other side of it. Each role's home below keeps
  // what is already there: a notification can open this screen over another one, and Back then returns to it.
  if (session === null) {
    return <RedirectReplacingHistory href="/sign-in" />
  }
  if (profileError) {
    return (
      <Screen>
        <Body>Your account could not be loaded. Check your connection and try again.</Body>
        <Button label="Try again" onPress={reloadProfile} />
        <Button label="Sign out" variant="ghost" onPress={(): void => void signOut()} />
      </Screen>
    )
  }
  // An account made with Google adds its phone number and account type once, before anything else.
  if (!isAccountSetupComplete) {
    return <RedirectReplacingHistory href="/complete-account" />
  }
  if (role === 'worker') {
    return <Redirect href="/worker" />
  }
  if (role === 'customer') {
    return <Redirect href="/customer" />
  }
  return <Redirect href="/use-website" />
}
