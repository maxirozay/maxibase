import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, setConfig, storage } from '../setup'
import { getSecondFactor } from '#server-utils/auth'
import { signInWithSSO } from '#server-utils/sso'
import { verifyOTP } from '#server-api/auth/otp/verify.post'

const email = 'user@example.com'
const setSession = vi.fn()
const createAuth = vi.fn(async ({ email }: { email: string }) => ({ id: 'new', email }))
const redirect = vi.fn()
let user: Record<string, any> | undefined

async function signIn() {
  const event: any = {}
  await signInWithSSO(event, email)
  return { cookies: event.cookies, location: redirect.mock.calls[0]![1] as string }
}

beforeEach(() => {
  resetTestState()
  setSession.mockClear()
  createAuth.mockClear()
  redirect.mockClear()
  user = { id: '1', email, credentials: [] }
  vi.stubGlobal('setSession', setSession)
  vi.stubGlobal('createAuth', createAuth)
  vi.stubGlobal('sendRedirect', redirect)
  vi.stubGlobal('getSecondFactor', getSecondFactor)
  vi.stubGlobal('getAuth', async () => {
    if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 })
    return user
  })
})

afterEach(() => vi.unstubAllGlobals())

describe('signInWithSSO', () => {
  it('signs in a user without a second factor', async () => {
    expect((await signIn()).location).toBe('/')
    expect(setSession).toHaveBeenCalledOnce()
  })

  it('asks for the TOTP with a token that proves the SSO sign-in', async () => {
    user!.totp = 'secret'
    const { cookies, location } = await signIn()
    expect(setSession).not.toHaveBeenCalled()
    expect(cookies).toEqual({ sso_email: email })

    const token = new URL(location, 'https://app.test').searchParams.get('token')!
    await expect(verifyOTP({} as any, email, '123456', false)).rejects.toMatchObject({
      statusCode: 400,
    })
    await expect(verifyOTP({} as any, email, token)).resolves.toBeUndefined()
  })

  it('asks for the passkey under forceMfa, without issuing a token', async () => {
    setConfig({ forceMfa: true })
    user!.credentials = [{ id: 'passkey' }]
    const { cookies, location } = await signIn()
    expect(setSession).not.toHaveBeenCalled()
    expect(cookies).toEqual({ sso_email: email })
    expect(location).toBe('/signin')
    expect(storage.size).toBe(0)
  })

  it('leaves passkeys optional without forceMfa', async () => {
    user!.credentials = [{ id: 'passkey' }]
    expect((await signIn()).location).toBe('/')
    expect(setSession).toHaveBeenCalledOnce()
  })

  it('creates an unknown user only when autoSignup is on', async () => {
    user = undefined
    await expect(signIn()).rejects.toMatchObject({ statusCode: 404 })
    expect(createAuth).not.toHaveBeenCalled()

    setConfig({ autoSignup: true })
    await signIn()
    expect(createAuth).toHaveBeenCalledOnce()
    expect(setSession).toHaveBeenCalledOnce()
  })
})
