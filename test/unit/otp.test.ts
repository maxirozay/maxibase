import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, setConfig, storage } from '../setup'
import handler, { verifyOTP } from '#server-api/auth/otp/verify.post'
import { requireSecondFactor } from '#server-utils/auth'
import requestHandler, { generateOTP } from '#server-api/auth/otp/get.post'
import { safePath } from '#shared-utils/url'
import { otpSchema } from '#server-utils/schemas'

const email = 'user@example.com'

function seed(overrides: Record<string, any> = {}) {
  storage.set(`auth:${email}`, {
    otp: 'hashed:123456',
    token: 'hashed:' + 'a'.repeat(32),
    attempts: 0,
    sentAt: Date.now(),
    ...overrides,
  })
}

beforeEach(() => {
  resetTestState()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
})

afterEach(() => vi.useRealTimers())

describe('generateOTP', () => {
  it('always returns six digits, never a short code from a leading zero', () => {
    for (let i = 0; i < 500; i++) {
      expect(generateOTP()).toMatch(/^[1-9]\d{5}$/)
    }
  })
})

describe('otpSchema', () => {
  it('accepts the code and the token that get.post issues', () => {
    expect(otpSchema.safeParse(generateOTP()).success).toBe(true)
    expect(otpSchema.safeParse('a'.repeat(43)).success).toBe(true)
  })

  // Every accepted value goes through scrypt, so its length has to be bounded.
  it('refuses a token longer than 64 characters', () => {
    expect(otpSchema.safeParse('a'.repeat(65)).success).toBe(false)
  })

  it('refuses anything between a code and a token', () => {
    expect(otpSchema.safeParse('1234567').success).toBe(false)
    expect(otpSchema.safeParse('a'.repeat(31)).success).toBe(false)
  })
})

describe('verifyOTP', () => {
  it('rejects when no code was requested', async () => {
    await expect(verifyOTP({} as any, email, '123456')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('accepts the code and consumes it', async () => {
    seed()
    await expect(verifyOTP({} as any, email, '123456')).resolves.toBeUndefined()
    expect(storage.get(`auth:${email}`)).toBeUndefined()
  })

  it('cannot replay a consumed code', async () => {
    seed()
    await verifyOTP({} as any, email, '123456')
    await expect(verifyOTP({} as any, email, '123456')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('keeps an unconsumed code but still counts the attempt', async () => {
    seed()
    for (let i = 0; i < 3; i++) await verifyOTP({} as any, email, '123456', false)
    await expect(verifyOTP({} as any, email, '123456', false)).rejects.toMatchObject({
      statusCode: 400,
    })
    expect(storage.get(`auth:${email}`)).toBeUndefined()
  })

  it('accepts the magic-link token on the same record', async () => {
    seed()
    await expect(verifyOTP({} as any, email, 'a'.repeat(32))).resolves.toBeUndefined()
    expect(storage.get(`auth:${email}`)).toBeUndefined()
  })

  it('does not accept the OTP where a token is expected, or the reverse', async () => {
    seed({ token: undefined })
    // Long input reads the token slot, which is empty here.
    await expect(verifyOTP({} as any, email, 'b'.repeat(32))).rejects.toMatchObject({
      statusCode: 400,
    })
  })

  it('stays valid until otp.maxAge', async () => {
    seed()
    vi.advanceTimersByTime(15 * 60 * 1000)
    await expect(verifyOTP({} as any, email, '123456')).resolves.toBeUndefined()
  })

  it('expires after otp.maxAge', async () => {
    seed()
    vi.advanceTimersByTime(15 * 60 * 1000 + 1)
    await expect(verifyOTP({} as any, email, '123456')).rejects.toMatchObject({ statusCode: 400 })
    expect(storage.get(`auth:${email}`)).toBeUndefined()
  })

  it('uses the configured otp.maxAge', async () => {
    setConfig({ otp: { maxAge: 60 } })
    seed()
    vi.advanceTimersByTime(60 * 1000 + 1)
    await expect(verifyOTP({} as any, email, '123456')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('counts a failed guess', async () => {
    seed()
    await expect(verifyOTP({} as any, email, '000000')).rejects.toMatchObject({ statusCode: 400 })
    expect(storage.get(`auth:${email}`).attempts).toBe(1)
  })

  it('allows three guesses and then burns the code', async () => {
    seed()
    for (let i = 0; i < 3; i++) {
      await expect(verifyOTP({} as any, email, '000000')).rejects.toMatchObject({ statusCode: 400 })
      expect(storage.get(`auth:${email}`)).toBeDefined()
    }

    // Fourth guess is refused outright, and the right code no longer works.
    await expect(verifyOTP({} as any, email, '000000')).rejects.toMatchObject({ statusCode: 400 })
    expect(storage.get(`auth:${email}`)).toBeUndefined()
    await expect(verifyOTP({} as any, email, '123456')).rejects.toMatchObject({ statusCode: 400 })
  })

  it('counts parallel guesses before checking them', async () => {
    seed()
    const guesses = ['000000', '111111', '222222', '123456'].map((otp) =>
      verifyOTP({} as any, email, otp),
    )
    const results = await Promise.allSettled(guesses)
    expect(results.every((r) => r.status === 'rejected')).toBe(true)
  })
})

describe('POST /api/auth/otp/verify', () => {
  const users = new Map<string, Record<string, any>>()
  const setSession = vi.fn(async (_event: unknown, user: unknown) => user)
  const createAuth = vi.fn(async ({ email }: { email: string }) => ({ id: 'new', email }))
  const verify = (otp = '123456') => handler({ body: { email, otp } } as any)

  beforeEach(() => {
    users.clear()
    setSession.mockClear()
    createAuth.mockClear()
    vi.stubGlobal('setSession', setSession)
    vi.stubGlobal('createAuth', createAuth)
    vi.stubGlobal('requireSecondFactor', requireSecondFactor)
    vi.stubGlobal('getAuth', async (_event: unknown, email: string) => {
      const user = users.get(email)
      if (!user) throw Object.assign(new Error('User not found'), { statusCode: 404 })
      return user
    })
  })

  afterEach(() => vi.unstubAllGlobals())

  it('signs in and consumes the code', async () => {
    users.set(email, { id: '1', email, credentials: [] })
    seed()
    await verify()
    expect(setSession).toHaveBeenCalledOnce()
    expect(storage.get(`auth:${email}`)).toBeUndefined()
  })

  it('keeps the code for /totp/verify when a TOTP is required', async () => {
    users.set(email, { id: '1', email, totp: 'secret', credentials: [] })
    seed()
    await expect(verify()).rejects.toMatchObject({ statusCode: 401, message: 'TOTP required' })
    expect(storage.get(`auth:${email}`)).toMatchObject({ attempts: 0 })
    expect(setSession).not.toHaveBeenCalled()
  })

  it('needs a valid code before telling an unknown email apart', async () => {
    seed()
    await expect(verify('000000')).rejects.toMatchObject({ message: 'Invalid OTP.' })
    await expect(verify()).rejects.toMatchObject({ statusCode: 404 })
    expect(createAuth).not.toHaveBeenCalled()
  })

  it('signs up an unknown email when autoSignup is on', async () => {
    setConfig({ autoSignup: true })
    seed()
    await verify()
    expect(createAuth).toHaveBeenCalledWith({ email }, expect.anything())
    expect(setSession).toHaveBeenCalledOnce()
  })
})

describe('POST /api/auth/otp/get', () => {
  const sendEmailTemplate = vi.fn(async () => ({
    messageId: '<id@smtp.test>',
    response: '250 2.0.0 Ok: queued as ABC123',
    envelope: { from: 'noreply@app.test', to: [email] },
  }))

  beforeEach(() => {
    sendEmailTemplate.mockClear()
    vi.stubGlobal('sendEmailTemplate', sendEmailTemplate)
    vi.stubGlobal('safePath', safePath)
  })

  afterEach(() => vi.unstubAllGlobals())

  // The SMTP result names the mail server and its replies, which with an
  // organization's own server is not ours to hand to whoever asks for a code.
  it('sends the code without returning the SMTP result', async () => {
    const result = await requestHandler({ body: { email } } as any)
    expect(sendEmailTemplate).toHaveBeenCalledOnce()
    expect(result).toBeUndefined()
  })

  it('keeps the token its own parameter whatever path is sent', async () => {
    await requestHandler({
      body: { email, path: '/signin?goto=/%09/x#a', goto: '/files?a=1' },
    } as any)
    const { magicLink } = (sendEmailTemplate.mock.calls[0] as any[])[2]
    const url = new URL(magicLink)
    expect(url.origin + url.pathname).toBe('https://app.test/signin')
    expect(url.searchParams.get('token')).toMatch(/^[\w-]{43}$/)
    expect(url.searchParams.get('goto')).toBe('/files?a=1')
    expect(url.hash).toBe('')
  })

  it('falls back to the sign-in page for a path to another host', async () => {
    await requestHandler({ body: { email, path: '//evil.test/x' } } as any)
    const { magicLink } = (sendEmailTemplate.mock.calls[0] as any[])[2]
    expect(new URL(magicLink).host).toBe('app.test')
  })
})
