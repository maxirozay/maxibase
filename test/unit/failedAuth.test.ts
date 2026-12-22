import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, storage } from '../setup'
import { passwordSchema } from '#server-utils/schemas'
import passwordHandler from '#server-api/auth/password.post'
import otpHandler from '#server-api/auth/otp/verify.post'

const email = 'user@example.com'
const recordFailedAuth = vi.fn(async () => {})
const user = { id: 'user-1', email, password: 'hashed:good-password-1234', credentials: [] }

beforeEach(() => {
  resetTestState()
  recordFailedAuth.mockClear()
  vi.stubGlobal('recordFailedAuth', recordFailedAuth)
  vi.stubGlobal('passwordSchema', passwordSchema)
  vi.stubGlobal('findAuthUserByEmail', async () => user)
  vi.stubGlobal('setSession', async () => ({}))
  vi.stubGlobal('requireSecondFactor', () => {})
})

afterEach(() => vi.unstubAllGlobals())

describe('failed sign-ins are recorded', () => {
  it('on a wrong password, not a right one', async () => {
    const signIn = (password: string) => passwordHandler({ body: { email, password } } as any)
    await expect(signIn('wrong-password-1234')).rejects.toMatchObject({ statusCode: 401 })
    expect(recordFailedAuth).toHaveBeenCalledOnce()
    await signIn('good-password-1234')
    expect(recordFailedAuth).toHaveBeenCalledOnce()
  })

  it('on a wrong OTP, not a missing one', async () => {
    const verify = (otp: string) => otpHandler({ body: { email, otp } } as any)
    await expect(verify('123456')).rejects.toMatchObject({ message: 'Request a new OTP.' })
    expect(recordFailedAuth).not.toHaveBeenCalled()

    storage.set(`auth:${email}`, { otp: 'hashed:123456', attempts: 0, sentAt: Date.now() })
    await expect(verify('654321')).rejects.toMatchObject({ message: 'Invalid OTP.' })
    expect(recordFailedAuth).toHaveBeenCalledOnce()
  })
})
