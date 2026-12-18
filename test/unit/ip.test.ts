import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, session, setConfig } from '../setup'
import { enforceRateLimit, rateLimitIP } from '#server-utils/rateLimit'
import { getClientIP, getStoredIP } from '#server-utils/ip'
import { log } from '#server-utils/log'

const values = vi.fn(async (_row: Record<string, unknown>) => {})
const event = {
  url: { pathname: '/api/auth' },
  req: { method: 'POST', headers: new Headers({ 'user-agent': 'Firefox' }) },
} as any

beforeEach(() => {
  resetTestState()
  values.mockClear()
  vi.stubGlobal('deriveSecret', async (purpose: string) => `secret for ${purpose}`)
  vi.stubGlobal('getStoredIP', getStoredIP)
  vi.stubGlobal('rateLimitIP', rateLimitIP)
  vi.stubGlobal('db', { insert: () => ({ values }) })
})

afterEach(() => vi.unstubAllGlobals())

const loggedIP = async (ip: string) => {
  vi.stubGlobal('getRequestIP', () => ip)
  await log('Password changed', { type: 'security', event })
  return values.mock.lastCall![0].ipAddress
}

describe('storeIp', () => {
  it('logs the IP address by default', async () => {
    setConfig({ rateLimit: { trustedProxies: 0 } })
    expect(await loggedIP('198.51.100.7')).toBe('198.51.100.7')
  })

  it('logs a hash that still identifies the IP when off', async () => {
    setConfig({ storeIp: false, rateLimit: { trustedProxies: 0 } })
    const hash = await loggedIP('198.51.100.7')
    expect(hash).toMatch(/^198\.51\.#[0-9a-f]{12}$/)
    expect(await loggedIP('198.51.100.7')).toBe(hash)
    expect(await loggedIP('198.51.100.8')).not.toBe(hash)
  })

  it('compares IPv6 addresses by network and IPv4-mapped ones as IPv4', async () => {
    setConfig({ storeIp: false, rateLimit: { trustedProxies: 0 } })
    const hash = await loggedIP('2001:db8:1:2::1')
    expect(hash).toMatch(/^2001:db8:#[0-9a-f]{12}$/)
    expect(await loggedIP('2001:db8:1:2:aaaa::9')).toBe(hash)
    expect(await loggedIP('2001:db8:1:3::1')).not.toBe(hash)
    expect(await loggedIP('::ffff:198.51.100.7')).toBe(await loggedIP('198.51.100.7'))
    expect(await loggedIP('unknown')).toMatch(/^#/)
  })

  it('keeps the real IP of admins when off, not of users', async () => {
    setConfig({ storeIp: false, rateLimit: { trustedProxies: 0 } })
    vi.stubGlobal('getClientIP', getClientIP)
    session.user = { id: 'a1', role: 'admin' }
    expect(await loggedIP('198.51.100.7')).toBe('198.51.100.7')
    session.user = { id: 'u1', role: 'user' }
    expect(await loggedIP('198.51.100.7')).toMatch(/^198\.51\.#/)
  })

  it('still bans by the real IP when off, but does not log it', async () => {
    setConfig({
      storeIp: false,
      rateLimit: { trustedProxies: 0, banMultiplier: 2, banSeconds: 60 },
    })
    vi.stubGlobal('getRequestIP', () => '198.51.100.7')
    vi.stubGlobal('getClientIP', getClientIP)
    vi.stubGlobal('log', log)
    const limited = { ...event, res: { headers: new Headers() } }
    const request = () =>
      enforceRateLimit(limited, '/api/abuse', { limit: 2, window: 60 }).catch((error) => error)
    for (let i = 0; i < 4; i++) await request()
    const hidden = expect.stringMatching(/^198\.51\.#/)
    expect(values.mock.calls.map(([row]) => [row.summary, row.ipAddress])).toEqual([
      ['Rate limit exceeded', hidden],
      ['Rate limit ban', hidden],
    ])
    await expect(request()).resolves.toMatchObject({ status: 429 })
    vi.stubGlobal('getRequestIP', () => '198.51.100.8')
    await expect(request()).resolves.toBeUndefined()
  })

  it('keys the hash with the app secret', async () => {
    setConfig({ storeIp: false, rateLimit: { trustedProxies: 0 } })
    const hash = await loggedIP('198.51.100.7')
    vi.stubGlobal('deriveSecret', async () => 'another secret')
    expect(await loggedIP('198.51.100.7')).not.toBe(hash)
  })
})
