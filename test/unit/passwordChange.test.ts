import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { logSpy, resetTestState, setConfig } from '../setup'
import { passwordSchema } from '#server-utils/schemas'
import handler from '#server-api/auth/index.post'

const password = 'correct horse battery'
let stored: string | undefined
let user: { id: string; email?: string }

const sendEmailTemplate = vi.fn(async () => {})
const revokeOtherUserTokens = vi.fn(async () => {})

beforeEach(() => {
  resetTestState()
  setConfig({ public: { password: { min: 16, max: 64 } } })
  stored = undefined
  user = { id: 'user-1', email: 'user@example.com' }
  sendEmailTemplate.mockReset()
  revokeOtherUserTokens.mockClear()
  vi.stubGlobal('revokeOtherUserTokens', revokeOtherUserTokens)
  vi.stubGlobal('passwordSchema', passwordSchema)
  vi.stubGlobal('requireRecentAuth', async () => ({ user }))
  vi.stubGlobal('sendEmailTemplate', sendEmailTemplate)
  vi.stubGlobal('db', {
    update: () => ({
      set: ({ password }: { password: string }) => ({
        where: async () => void (stored = password),
      }),
    }),
  })
})

afterEach(() => vi.unstubAllGlobals())

const change = (body: object) => (handler as any)({ body: { password, ...body } })

describe('POST /api/auth', () => {
  it('stores the hash, logs it and warns by email', async () => {
    await change({ locale: 'fr' })
    expect(stored).toBe(`hashed:${password}`)
    expect(logSpy).toHaveBeenCalledWith('Password changed', {
      type: 'security',
      event: expect.anything(),
    })
    expect(sendEmailTemplate).toHaveBeenCalledWith('passwordChanged', {
      to: user.email,
      locale: 'fr',
    })
  })

  it('keeps the new password when the email fails', async () => {
    sendEmailTemplate.mockRejectedValue(new Error('SMTP down'))
    await expect(change({})).resolves.toBeUndefined()
    expect(stored).toBe(`hashed:${password}`)
  })

  it('keeps other devices signed in by default', async () => {
    await change({})
    expect(revokeOtherUserTokens).not.toHaveBeenCalled()
  })

  it('signs out other devices when asked', async () => {
    await change({ signOutOthers: true })
    expect(revokeOtherUserTokens).toHaveBeenCalledWith(expect.anything(), user.id)
  })

  it('sends no email to an anonymous user', async () => {
    user = { id: 'user-1' }
    await change({})
    expect(stored).toBe(`hashed:${password}`)
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })
})
