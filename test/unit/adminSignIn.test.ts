import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, setConfig, logSpy } from '../setup'
import { setSession } from '#server-utils/auth'

// Any query chain resolves to `result` once awaited
function chain(result: unknown): any {
  const proxy: any = new Proxy(() => {}, {
    get: (_target, key) =>
      key === 'then'
        ? (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject)
        : () => proxy,
  })
  return proxy
}

let knownSignIns: unknown[] = []
const select = vi.fn(() => chain(knownSignIns))
const sendEmailTemplate = vi.fn(async () => {})
const event = { ip: '198.51.100.7' }
const admin = { id: 'a1', email: 'admin@app.test', role: 'admin' as const, locale: 'fr' }

beforeEach(() => {
  resetTestState()
  setConfig({
    session: { maxAge: 3600, unique: false },
    refreshToken: { maxAge: 86400 },
    logs: { retentionDays: 90 },
  })
  knownSignIns = []
  select.mockClear()
  sendEmailTemplate.mockClear()
  // select finds the earlier sign-ins, the refresh token queries need no answer
  vi.stubGlobal(
    'db',
    new Proxy({ select }, { get: (db, key) => db[key as 'select'] ?? (() => chain(undefined)) }),
  )
  vi.stubGlobal('replaceUserSession', async (_event: unknown, data: unknown) => data)
  vi.stubGlobal('sendEmailTemplate', sendEmailTemplate)
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('admin sign-in', () => {
  it('emails the admin when they sign in from an IP not seen before', async () => {
    await setSession(event as any, admin)
    expect(logSpy).toHaveBeenCalledWith('Admin signed in', { type: 'security', event })
    expect(sendEmailTemplate).toHaveBeenCalledWith('newSignIn', {
      to: 'admin@app.test',
      locale: 'fr',
      params: expect.objectContaining({ ip: '198.51.100.7', retentionDays: 90 }),
    })
  })

  it('logs but does not email a sign-in from a known IP', async () => {
    knownSignIns = [{ id: 1 }]
    await setSession(event as any, admin)
    expect(logSpy).toHaveBeenCalledOnce()
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })

  it('leaves other users and session refreshes alone', async () => {
    await setSession(event as any, { ...admin, role: 'user' })
    await setSession(event as any, admin, { refresh: false })
    expect(select).not.toHaveBeenCalled()
    expect(logSpy).not.toHaveBeenCalled()
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })

  it('does not fail the sign-in when the email cannot be sent', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    sendEmailTemplate.mockRejectedValueOnce(new Error('smtp down'))
    await expect(setSession(event as any, admin)).resolves.toBeDefined()
    await new Promise((resolve) => setTimeout(resolve))
    expect(consoleError).toHaveBeenCalledWith('New sign-in email not sent', expect.any(Error))
    consoleError.mockRestore()
  })
})
