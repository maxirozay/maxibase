import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestState, logSpy } from '../setup'
import errorsPlugin from '../../layers/base/server/plugins/errors'

let report: (error: Error, context: { event?: unknown }) => Promise<void>
;(errorsPlugin as any)({ hooks: { hook: (_: string, handler: any) => (report = handler) } })

const event = { url: new URL('https://app.test/api/orders') }
const httpError = (details: object) =>
  Object.assign(new Error('HTTPError'), { name: 'HTTPError', ...details })

beforeEach(() => resetTestState())

describe('errors plugin', () => {
  it('logs an error nobody caught', async () => {
    const error = new TypeError('x is undefined')
    await report(httpError({ unhandled: true, cause: error }), { event })
    expect(logSpy).toHaveBeenCalledWith('x is undefined', {
      data: { stack: error.stack },
      type: 'error',
      event,
    })
  })

  it('logs why a 5xx thrown with createError happened', async () => {
    const cause = new Error('smtp down')
    await report(httpError({ status: 502, cause }), { event })
    expect(logSpy).toHaveBeenCalledWith('smtp down', expect.anything())
  })

  it('leaves out the 4xx', async () => {
    await report(httpError({ status: 404 }), { event })
    expect(logSpy).not.toHaveBeenCalled()
  })

  it('leaves out the parameters of a failed query', async () => {
    const cause = new Error('relation "users" does not exist')
    const error = new Error('Failed query: select 1\nparams: jane@app.test', { cause })
    await report(httpError({ unhandled: true, cause: error }), { event })
    expect(logSpy).toHaveBeenCalledOnce()
    expect(JSON.stringify(logSpy.mock.calls)).not.toContain('jane@app.test')
  })

  it('leaves out a request the user interrupted', async () => {
    const error = httpError({ unhandled: true, cause: new Error('aborted') })
    await report(error, { event: { ...event, req: { signal: { aborted: true } } } })
    expect(logSpy).not.toHaveBeenCalled()
    await report(error, { event: { ...event, req: { signal: { aborted: false } } } })
    expect(logSpy).toHaveBeenCalledOnce()
  })

  it('does not throw when the log cannot be saved', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    logSpy.mockRejectedValueOnce(new Error('no database'))
    await expect(report(new Error('boom'), {})).resolves.toBeUndefined()
    expect(consoleSpy).toHaveBeenCalledOnce()
    consoleSpy.mockRestore()
  })
})
