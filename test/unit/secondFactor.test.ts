import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { generate, generateSecret } from 'otplib'
import { logSpy, resetTestState, setConfig } from '../setup'
import { hashRefreshToken, isNewDevice } from '#server-utils/auth'
import { reportSecondFactorChange } from '#server-utils/secondFactor'
import confirm from '#server-api/auth/totp/confirm.post'
import disable from '#server-api/auth/totp/disable.post'
import deletePasskey from '#server-api/auth/webauthn/index.delete'

const DAY = 24 * 60 * 60 * 1000
const sendEmailTemplate = vi.fn(async () => {})
let firstSignInAt: Date | null
let user: { id: string; email: string | null; locale: string | null }
let deleted: { id: string }[]
let event: any

beforeEach(() => {
  resetTestState()
  firstSignInAt = new Date(Date.now() - DAY)
  user = { id: 'user-1', email: 'user@example.com', locale: 'fr' }
  deleted = [{ id: 'passkey-1' }]
  event = { cookies: { refresh_token: 'token' } }
  sendEmailTemplate.mockReset()
  sendEmailTemplate.mockResolvedValue(undefined)

  const rows = Object.assign(Promise.resolve([{ id: 'other' }, { id: 'passkey-1' }]), {
    for: async () => [{ totp: 'secret' }],
  })
  const db = {
    query: {
      authRefreshTokens: {
        findFirst: async ({ where }: any) =>
          where.token === hashRefreshToken('token') ? { firstSignInAt } : undefined,
      },
    },
    select: () => ({ from: () => ({ where: () => rows }) }),
    update: () => ({ set: () => ({ where: async () => {} }) }),
    delete: () => ({ where: () => ({ returning: async () => deleted }) }),
    transaction: (run: any) => run(db),
  }
  vi.stubGlobal('db', db)
  vi.stubGlobal('daysToMilliseconds', (days: number) => days * DAY)
  vi.stubGlobal('isNewDevice', isNewDevice)
  vi.stubGlobal('requireAuthUser', async () => user)
  vi.stubGlobal('requireRecentAuth', async () => ({ user }))
  vi.stubGlobal('setSession', async () => {})
  vi.stubGlobal('sendEmailTemplate', sendEmailTemplate)
  vi.stubGlobal('reportSecondFactorChange', reportSecondFactorChange)
})

afterEach(() => vi.unstubAllGlobals())

const expectReport = (summary: string, template: string, factor: string) => {
  expect(logSpy).toHaveBeenCalledExactlyOnceWith(summary, { type: 'security', event })
  expect(sendEmailTemplate).toHaveBeenCalledExactlyOnceWith(template, {
    to: 'user@example.com',
    locale: 'fr',
    params: { factor },
  })
}

describe('reportSecondFactorChange', () => {
  it('only logs a change from a device signed in for a week', async () => {
    firstSignInAt = new Date(Date.now() - 7 * DAY)
    await reportSecondFactorChange(event, 'added', 'Passkey')
    expect(logSpy).toHaveBeenCalledOnce()
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })

  it('emails a change from a newer device', async () => {
    firstSignInAt = new Date(Date.now() - 7 * DAY + 60_000)
    await reportSecondFactorChange(event, 'added', 'Passkey')
    expectReport('Passkey added', 'secondFactorAdded', 'Passkey')
  })

  it('treats a device without a date or token as new', async () => {
    firstSignInAt = null
    await reportSecondFactorChange(event, 'added', 'TOTP')
    await reportSecondFactorChange({} as any, 'added', 'TOTP')
    expect(sendEmailTemplate).toHaveBeenCalledTimes(2)
  })

  it('does not fail with the email, nor email an anonymous user', async () => {
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    sendEmailTemplate.mockRejectedValueOnce(new Error('SMTP down'))
    await expect(reportSecondFactorChange(event, 'added', 'TOTP')).resolves.toBeUndefined()
    user.email = null
    await reportSecondFactorChange(event, 'added', 'TOTP')
    expect(sendEmailTemplate).toHaveBeenCalledOnce()
  })
})

describe('second factor routes', () => {
  it('reports a new TOTP, not a wrong code', async () => {
    const secret = generateSecret()
    const token = await generate({ secret })
    const wrong = token.replace(/^./, (digit) => String((Number(digit) + 1) % 10))
    event.body = { secret, token: wrong }
    await expect((confirm as any)(event)).rejects.toMatchObject({ statusCode: 400 })
    expect(logSpy).not.toHaveBeenCalled()

    event.body = { secret, token }
    await (confirm as any)(event)
    expectReport('TOTP added', 'secondFactorAdded', 'TOTP')
  })

  it('reports a disabled TOTP', async () => {
    await (disable as any)(event)
    expectReport('TOTP removed', 'secondFactorRemoved', 'TOTP')
  })

  it.each([true, false])('reports a deleted passkey with forceMfa %s', async (forceMfa) => {
    setConfig({ forceMfa })
    event.body = { credentialId: 'passkey-1' }
    await (deletePasskey as any)(event)
    expectReport('Passkey removed', 'secondFactorRemoved', 'Passkey')
  })

  it('reports nothing when no passkey was deleted', async () => {
    deleted = []
    event.body = { credentialId: 'someone-else' }
    await (deletePasskey as any)(event)
    expect(logSpy).not.toHaveBeenCalled()
  })
})
