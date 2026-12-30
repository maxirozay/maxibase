import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, setConfig } from '../setup'
import { log } from '#server-utils/log'
import { drizzle } from 'drizzle-orm/node-postgres'

let todaysDuplicates = 0
const admins = [{ email: 'admin@app.test', locale: 'fr' }]
const query = vi.fn(async ({ text }: { text: string }) => {
  if (text.includes('from "auth"."users"')) return { rows: admins.map((a) => [a.email, a.locale]) }
  if (text.startsWith('select')) {
    return { rows: Array.from({ length: Math.min(todaysDuplicates, 100) }, (_, i) => [i + 1]) }
  }
  return { rows: [] }
})
const sendEmailTemplate = vi.fn(async () => {})
const statements = () => query.mock.calls.map(([q]) => q.text)

beforeEach(() => {
  resetTestState()
  query.mockClear()
  sendEmailTemplate.mockClear()
  vi.stubGlobal('db', drizzle({ client: { query } as any }))
  vi.stubGlobal('sendEmailTemplate', sendEmailTemplate)
})

afterEach(() => vi.unstubAllGlobals())

describe('log duplicates', () => {
  it('inserts a row below 100 duplicates today', async () => {
    todaysDuplicates = 98
    await log('boom', { type: 'error' })
    expect(statements()).toEqual([
      expect.stringMatching(/^select .*"time" >= \$\d+\)\) order by/),
      expect.stringMatching(/^insert/),
    ])
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })

  it('emails the admins on the 100th', async () => {
    todaysDuplicates = 99
    await log('boom', { type: 'error' })
    await vi.waitFor(() => expect(sendEmailTemplate).toHaveBeenCalledOnce())
    expect(sendEmailTemplate).toHaveBeenCalledWith('logAlert', {
      to: 'admin@app.test',
      locale: 'fr',
      params: {
        summary: 'boom',
        origin: 'server',
        type: 'error',
        count: 100,
        logsUrl: 'https://app.test/admin/logs',
      },
    })
  })

  it('emails only the admins of the list, when there is one', async () => {
    todaysDuplicates = 99
    setConfig({ logs: { alertEmails: 'dev@app.test' } })
    admins.push({ email: 'dev@app.test', locale: 'en' })
    await log('boom', { type: 'error' })
    await vi.waitFor(() => expect(sendEmailTemplate).toHaveBeenCalledOnce())
    expect(sendEmailTemplate).toHaveBeenCalledWith(
      'logAlert',
      expect.objectContaining({ to: 'dev@app.test' }),
    )
    admins.pop()
  })

  it('increments the latest row past 100, without leftovers of the previous occurrence', async () => {
    todaysDuplicates = 100
    await log('boom', { type: 'error' })
    expect(statements()).toHaveLength(2)
    expect(statements()[1]).toMatch(/^update .*"count" = .*"count" \+ 1/)
    expect(statements()[1]).toMatch(/"user_id" = \$\d+, "data" = \$\d+/)
    expect(sendEmailTemplate).not.toHaveBeenCalled()
  })

  it('never merges security logs', async () => {
    todaysDuplicates = 100
    await log('Password changed', { type: 'security' })
    expect(statements()).toEqual([expect.stringMatching(/^insert/)])
  })
})
