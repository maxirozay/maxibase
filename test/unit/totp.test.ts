import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { generate, generateSecret } from 'otplib'
import { resetTestState } from '../setup'
import { passwordSchema } from '#server-utils/schemas'
import { enforceRateLimit } from '#server-utils/rateLimit'
import confirm from '#server-api/auth/totp/confirm.post'
import verifyHandler, { checkTOTP } from '#server-api/auth/totp/verify.post'

const requireRecentAuth = vi.fn(async () => ({ user: { id: 'user-1' } }))

beforeEach(() => {
  resetTestState()
  requireRecentAuth.mockClear()
  vi.stubGlobal('requireRecentAuth', requireRecentAuth)
})

describe('POST /api/auth/totp/confirm', () => {
  // The secret is stored as sent, so it is bounded like the one generateSecret issues.
  it('refuses a secret longer than 64 characters', async () => {
    await expect(
      confirm({ body: { secret: 'A'.repeat(65), token: '123456' } } as any),
    ).rejects.toThrow()
    expect(requireRecentAuth).not.toHaveBeenCalled()
  })

  it('accepts the length of a generated secret', async () => {
    const secret = generateSecret()
    const code = await generate({ secret })
    const wrong = code.replace(/^./, (digit) => String((Number(digit) + 1) % 10))
    // Past validation, the wrong code is refused by the TOTP check instead.
    await expect(confirm({ body: { secret, token: wrong } } as any)).rejects.toMatchObject({
      statusCode: 400,
      message: 'Invalid code.',
    })
    expect(requireRecentAuth).toHaveBeenCalledOnce()
  })
})

describe('checkTOTP', () => {
  it('accepts a code once and refuses it the second time', async () => {
    const secret = generateSecret()
    const token = await generate({ secret })
    expect(await checkTOTP('user-1', secret, token)).toBe(true)
    expect(await checkTOTP('user-1', secret, token)).toBe(false)
  })

  it('keeps the used steps of each user apart', async () => {
    const secret = generateSecret()
    const token = await generate({ secret })
    expect(await checkTOTP('user-1', secret, token)).toBe(true)
    expect(await checkTOTP('user-2', secret, token)).toBe(true)
  })

  it('refuses a wrong code without spending the step', async () => {
    const secret = generateSecret()
    const token = await generate({ secret })
    const wrong = token.replace(/^./, (digit) => String((Number(digit) + 1) % 10))
    expect(await checkTOTP('user-1', secret, wrong)).toBe(false)
    expect(await checkTOTP('user-1', secret, token)).toBe(true)
  })

  it('lets one of two parallel uses of a code through', async () => {
    const secret = generateSecret()
    const token = await generate({ secret })
    const results = await Promise.allSettled([
      checkTOTP('user-1', secret, token),
      checkTOTP('user-1', secret, token),
    ])
    const accepted = results.filter((r) => r.status === 'fulfilled' && r.value === true)
    expect(accepted).toHaveLength(1)
  })
})

describe('POST /api/auth/totp/verify', () => {
  const email = 'user@example.com'
  const secret = generateSecret()
  const user = { id: 'user-9', email, password: 'hashed:good-password-1234', totp: secret }
  const setSession = vi.fn(async () => ({}))
  const verify = (token: string) =>
    verifyHandler({
      body: { email, password: 'good-password-1234', token },
      res: { headers: new Headers() },
    } as any)
  const wrongCode = async () =>
    (await generate({ secret })).replace(/^./, (digit) => String((Number(digit) + 1) % 10))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.stubGlobal('passwordSchema', passwordSchema)
    vi.stubGlobal('enforceRateLimit', enforceRateLimit)
    vi.stubGlobal('findAuthUserByEmail', async () => user)
    vi.stubGlobal('setSession', setSession)
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('allows 10 codes a day', async () => {
    for (let i = 0; i < 10; i++) {
      await expect(verify(await wrongCode())).rejects.toMatchObject({ statusCode: 400 })
    }
    await expect(verify(await generate({ secret }))).rejects.toMatchObject({ statusCode: 429 })
    expect(setSession).not.toHaveBeenCalled()

    vi.setSystemTime(Date.now() + 24 * 60 * 60 * 1000 + 1)
    await expect(verify(await generate({ secret }))).resolves.toBeUndefined()
    expect(setSession).toHaveBeenCalled()
  })
})
