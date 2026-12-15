import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, session } from '../setup'
import middleware from '../../layers/base/server/middleware/1-session'

const getTokenUser = vi.fn()
const replaceUserSession = vi.fn(async () => {})
const setSession = vi.fn(async (_event: unknown, user: any) => ({
  user: { id: user.id, email: user.email, role: user.role || 'user' },
}))
const run = () => (middleware as any)({ cookies: { refresh_token: 'token' } })

beforeEach(() => {
  resetTestState()
  session.user = { id: 'user-1', email: 'user@example.com', role: 'admin' }
  getTokenUser.mockReset()
  getTokenUser.mockResolvedValue({ id: 'user-1', email: 'user@example.com', role: 'admin' })
  replaceUserSession.mockClear()
  setSession.mockClear()
  vi.stubGlobal('getTokenUser', getTokenUser)
  vi.stubGlobal('replaceUserSession', replaceUserSession)
  vi.stubGlobal('setSession', setSession)
})

afterEach(() => vi.unstubAllGlobals())

describe('session middleware', () => {
  it('keeps a session whose refresh token is live', async () => {
    await run()
    expect(session.user).toMatchObject({ id: 'user-1', role: 'admin' })
    expect(replaceUserSession).not.toHaveBeenCalled()
    expect(setSession).not.toHaveBeenCalled()
  })

  it('ends a session whose refresh token was revoked or whose user was deleted', async () => {
    getTokenUser.mockResolvedValue(null)
    await run()
    expect(session.user).toBeUndefined()
    expect(replaceUserSession).toHaveBeenCalledWith(expect.anything(), { authenticatedAt: 0 })
  })

  it('ends a session copied without its refresh token', async () => {
    await (middleware as any)({})
    expect(session.user).toBeUndefined()
    expect(getTokenUser).not.toHaveBeenCalled()
  })

  it('ends a session whose token belongs to another user', async () => {
    getTokenUser.mockResolvedValue({ id: 'user-2', email: 'other@example.com', role: 'user' })
    await run()
    expect(session.user).toBeUndefined()
  })

  it('applies a role change to the live session', async () => {
    getTokenUser.mockResolvedValue({ id: 'user-1', email: 'user@example.com', role: null })
    await run()
    expect(setSession).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      refresh: false,
    })
    expect(session.user).toMatchObject({ role: 'user' })
  })
})
