import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState } from '../setup'
import handler from '#server-api/files/[...path].get'

const getFile = vi.fn(async () => 'file')
const request = (query: Record<string, string>) =>
  handler({ query, res: { headers: new Headers() } } as any)

beforeEach(() => {
  resetTestState()
  getFile.mockClear()
  vi.stubGlobal('getFile', getFile)
  vi.stubGlobal('getCacheControl', () => 'private')
  vi.stubGlobal('getRouterParam', () => 'u/123/a.txt')
  vi.stubGlobal('getValidatedQuery', async (event: any, parse: (query: unknown) => unknown) =>
    parse(event.query),
  )
})

afterEach(() => vi.unstubAllGlobals())

describe('GET /api/files/[...path]', () => {
  it('accepts a link of up to one day', async () => {
    await expect(request({ expireIn: '86400' })).resolves.toBe('file')
    expect(getFile).toHaveBeenCalledWith(expect.anything(), 'u/123/a.txt', {
      isPrivate: true,
      expireIn: 86400,
      redirect: undefined,
    })
  })

  it('refuses a longer link', async () => {
    await expect(request({ expireIn: '86401' })).rejects.toThrow()
    expect(getFile).not.toHaveBeenCalled()
  })
})
