import { describe, it, expect, beforeEach, vi } from 'vitest'
import { generate, generateSecret } from 'otplib'
import { resetTestState } from '../setup'
import confirm from '#server-api/auth/totp/confirm.post'
import { checkTOTP } from '#server-api/auth/totp/verify.post'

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
