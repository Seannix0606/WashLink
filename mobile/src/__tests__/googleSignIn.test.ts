// SSO-1: Google sign-in on the phone goes through Supabase Auth in the system browser, with the PKCE flow: only the app that
// started the sign-in can turn the returned code into a session.
const mockDoubles = {
  createClient: jest.fn(),
  signInWithOAuth: jest.fn(),
  exchangeCodeForSession: jest.fn(),
  openAuthSessionAsync: jest.fn(),
  setSession: jest.fn(),
}

jest.mock('@supabase/supabase-js', () => ({
  createClient: (...args: unknown[]): unknown => {
    mockDoubles.createClient(...args)
    return { auth: { signInWithOAuth: mockDoubles.signInWithOAuth, exchangeCodeForSession: mockDoubles.exchangeCodeForSession } }
  },
}))
jest.mock('expo-web-browser', () => ({ openAuthSessionAsync: (...args: unknown[]): unknown => mockDoubles.openAuthSessionAsync(...args) }))
jest.mock('expo-linking', () => ({ createURL: (path: string): string => `washlink://${path}` }))
jest.mock('../lib/api', () => ({ supabase: { auth: { setSession: (...args: unknown[]): unknown => mockDoubles.setSession(...args) } } }))

type SignIn = () => Promise<{ kind: string; message?: string }>

function load(): SignIn {
  let signIn: SignIn | undefined
  jest.isolateModules(() => {
    signIn = (jest.requireActual('../lib/googleSignIn') as { signInWithGoogle: SignIn }).signInWithGoogle
  })
  return signIn as SignIn
}

const messages = jest.requireActual('@washlink/shared').SOCIAL_SIGN_IN_MESSAGES as Record<string, string>

describe('Google sign-in on the phone', () => {
  const env = { url: process.env.EXPO_PUBLIC_SUPABASE_URL, key: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY }

  beforeEach(() => {
    jest.clearAllMocks()
    process.env.EXPO_PUBLIC_SUPABASE_URL = 'https://project.supabase.example'
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = 'public-anon-key'
    mockDoubles.signInWithOAuth.mockResolvedValue({ data: { url: 'https://project.supabase.example/auth/v1/authorize?provider=google' }, error: null })
    mockDoubles.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'washlink://auth-callback?code=one-time-code' })
    mockDoubles.exchangeCodeForSession.mockResolvedValue({ data: { session: { access_token: 'access', refresh_token: 'refresh' } }, error: null })
    mockDoubles.setSession.mockResolvedValue({ error: null })
  })

  afterAll(() => {
    process.env.EXPO_PUBLIC_SUPABASE_URL = env.url
    process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY = env.key
  })

  it('uses PKCE on a client that keeps nothing, then hands the session to the app', async () => {
    await expect(load()()).resolves.toEqual({ kind: 'signed_in' })
    expect(mockDoubles.createClient).toHaveBeenCalledWith('https://project.supabase.example', 'public-anon-key',
      { auth: expect.objectContaining({ flowType: 'pkce', persistSession: false, autoRefreshToken: false }) })
    expect(mockDoubles.signInWithOAuth).toHaveBeenCalledWith({
      provider: 'google',
      options: { redirectTo: 'washlink://auth-callback', skipBrowserRedirect: true, queryParams: { prompt: 'select_account' } },
    })
    expect(mockDoubles.openAuthSessionAsync).toHaveBeenCalledWith('https://project.supabase.example/auth/v1/authorize?provider=google', 'washlink://auth-callback')
    expect(mockDoubles.exchangeCodeForSession).toHaveBeenCalledWith('one-time-code')
    expect(mockDoubles.setSession).toHaveBeenCalledWith({ access_token: 'access', refresh_token: 'refresh' })
  })

  it('is a quiet cancel when the browser is closed', async () => {
    mockDoubles.openAuthSessionAsync.mockResolvedValue({ type: 'cancel' })
    await expect(load()()).resolves.toEqual({ kind: 'cancelled' })
    expect(mockDoubles.exchangeCodeForSession).not.toHaveBeenCalled()
  })

  it('is a quiet cancel when Google reports the person said no', async () => {
    mockDoubles.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'washlink://auth-callback?error=access_denied' })
    await expect(load()()).resolves.toEqual({ kind: 'cancelled' })
  })

  it('explains a provider that is not set up', async () => {
    mockDoubles.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'washlink://auth-callback?error=invalid_request&error_code=provider_disabled' })
    await expect(load()()).resolves.toEqual({ kind: 'error', message: messages.notAvailable })
    expect(mockDoubles.setSession).not.toHaveBeenCalled()
  })

  it('does not sign in when the code cannot be exchanged', async () => {
    mockDoubles.exchangeCodeForSession.mockResolvedValue({ data: { session: null }, error: { code: 'flow_state_expired', message: 'flow state expired' } })
    await expect(load()()).resolves.toEqual({ kind: 'error', message: messages.expired })
    expect(mockDoubles.setSession).not.toHaveBeenCalled()
  })

  it('refuses an address with no code', async () => {
    mockDoubles.openAuthSessionAsync.mockResolvedValue({ type: 'success', url: 'washlink://auth-callback' })
    await expect(load()()).resolves.toEqual({ kind: 'error', message: messages.generic })
  })

  it('says it is offline when the network fails', async () => {
    mockDoubles.signInWithOAuth.mockRejectedValue(new TypeError('Network request failed'))
    await expect(load()()).resolves.toEqual({ kind: 'error', message: messages.offline })
  })

  it('does not start without server settings', async () => {
    delete process.env.EXPO_PUBLIC_SUPABASE_URL
    await expect(load()()).resolves.toEqual({ kind: 'error', message: messages.notAvailable })
    expect(mockDoubles.signInWithOAuth).not.toHaveBeenCalled()
  })
})
