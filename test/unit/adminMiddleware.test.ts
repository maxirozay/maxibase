import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, session } from '../setup'
import { requireAdmin } from '#server-utils/access'
import middleware from '../../layers/base/server/middleware/3-admin'

// The admin routes check nothing themselves: this middleware is their only guard
const run = (pathname: string) => (middleware as any)({ url: new URL(pathname, 'http://app.test') })

beforeEach(() => {
  resetTestState()
  vi.stubGlobal('requireAdmin', requireAdmin)
})

afterEach(() => vi.unstubAllGlobals())

describe('admin middleware', () => {
  it('lets an admin through', async () => {
    session.user = { id: 'admin-1', role: 'admin' }
    await expect(run('/api/admin/logs')).resolves.toBeUndefined()
  })

  it('refuses a signed-in user who is not an admin', async () => {
    session.user = { id: 'user-1', role: 'user' }
    await expect(run('/api/admin/logs')).rejects.toMatchObject({ statusCode: 403 })
    await expect(run('/api/admin//logs')).rejects.toMatchObject({ statusCode: 403 })
  })

  it('refuses a visitor without a session', async () => {
    await expect(run('/api/admin/logs')).rejects.toMatchObject({ statusCode: 401 })
  })

  it('leaves the other routes alone', async () => {
    session.user = { id: 'user-1', role: 'user' }
    await expect(run('/api/auth')).resolves.toBeUndefined()
    await expect(run('/api/administration')).resolves.toBeUndefined()
  })
})
