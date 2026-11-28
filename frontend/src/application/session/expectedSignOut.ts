/**
 * Marks a sign-out the app asked for itself (the Sign out button, finishing a password reset, deleting the account), so the
 * auth listener does not tell the person their session ended. A mark is only honoured for a few seconds.
 */
const EXPECTED_FOR_MILLISECONDS = 15_000

let expectedUntil = 0

export function markSignOutExpected(now: number = Date.now()): void {
  expectedUntil = now + EXPECTED_FOR_MILLISECONDS
}

export function isSignOutExpected(now: number = Date.now()): boolean {
  return now <= expectedUntil
}

export function clearExpectedSignOut(): void {
  expectedUntil = 0
}
