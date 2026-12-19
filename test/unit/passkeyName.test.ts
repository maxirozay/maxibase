import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getPasskeyName } from '#server-utils/webauthn'

const aaguid = 'bada5566-a7aa-401f-bd96-45619a55120d'
const fetchList = vi.fn()

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-19T10:00:00Z') })
  fetchList.mockReset()
  fetchList.mockImplementation(async () => Response.json({ [aaguid]: { name: '1Password' } }))
  vi.stubGlobal('fetch', fetchList)
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('getPasskeyName', () => {
  it('names a passkey after its provider, without sending its AAGUID', async () => {
    await expect(getPasskeyName(aaguid)).resolves.toBe('1Password 2026-12-19')
    expect(JSON.stringify(fetchList.mock.calls)).not.toContain(aaguid)
  })

  it('keeps only the date for an unknown provider', async () => {
    await expect(getPasskeyName('00000000-0000-0000-0000-000000000000')).resolves.toBe('2026-12-19')
  })

  it('keeps only the date when the list cannot be fetched or read', async () => {
    fetchList.mockRejectedValueOnce(new Error('timeout'))
    await expect(getPasskeyName(aaguid)).resolves.toBe('2026-12-19')
    fetchList.mockResolvedValueOnce(new Response('Not found', { status: 404 }))
    await expect(getPasskeyName(aaguid)).resolves.toBe('2026-12-19')
  })

  it('fits the 64 characters a user can save', async () => {
    fetchList.mockResolvedValueOnce(Response.json({ [aaguid]: { name: 'x'.repeat(200) } }))
    expect((await getPasskeyName(aaguid)).length).toBeLessThanOrEqual(64)
  })
})
