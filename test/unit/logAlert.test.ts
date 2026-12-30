import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, session, setConfig } from '../setup'
import { getsLogAlerts } from '#server-utils/log'
import handler from '#server-api/admin/log-alert.get'

const findFirst = vi.fn(async (): Promise<unknown> => ({ id: 1 }))
const call = () => (handler as any)({ query: { from: '2026-01-01T00:00:00Z' } })

beforeEach(() => {
  resetTestState()
  findFirst.mockClear()
  session.user = { id: 'admin-1', role: 'admin', email: 'dev@app.test' }
  vi.stubGlobal('getsLogAlerts', getsLogAlerts)
  vi.stubGlobal('getValidatedQuery', async (event: any, parse: Function) => parse(event.query))
  vi.stubGlobal('db', { query: { authLogs: { findFirst } } })
})

afterEach(() => vi.unstubAllGlobals())

describe('GET /api/admin/log-alert', () => {
  it('tells every admin without a list', async () => {
    expect(await call()).toEqual({ hasErrors: true })
    findFirst.mockResolvedValueOnce(undefined)
    expect(await call()).toEqual({ hasErrors: false })
  })

  it('tells only the admins of the list', async () => {
    setConfig({ logs: { alertEmails: 'other@app.test, Dev@app.test' } })
    expect(await call()).toEqual({ hasErrors: true })
    session.user!.email = 'client@app.test'
    expect(await call()).toEqual({ hasErrors: false })
    delete session.user!.email
    expect(await call()).toEqual({ hasErrors: false })
  })
})
