import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, logSpy, session, config, setConfig } from '../setup'
import {
  checkFailedAuth,
  recordFailedAuth,
  enforceAccountLimit,
  enforceOTPEmailCap,
  enforceRateLimit,
  rateLimitIP,
} from '#server-utils/rateLimit'

const rule = { limit: 3, window: 60 }
// The response headers take the Retry-After of a rejected request
const ipEvent = (ip: string) => ({ ip, res: { headers: new Headers() } }) as any
const event = ipEvent('203.0.113.1')

// The limiter keeps one module-level map, so every test needs its own route key.
let routeId = 0
const nextRoute = () => `/api/test/${routeId++}`

beforeEach(() => {
  resetTestState()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
})

afterEach(() => vi.useRealTimers())

async function hit(route: string, times: number, ev: any = event) {
  for (let i = 0; i < times; i++) await enforceRateLimit(ev, route, rule)
}

describe('enforceRateLimit', () => {
  it('allows requests up to the limit', async () => {
    const route = nextRoute()
    await expect(hit(route, rule.limit)).resolves.toBeUndefined()
  })

  it('throws 429 on the request past the limit', async () => {
    const route = nextRoute()
    await hit(route, rule.limit)
    const rejected = ipEvent('203.0.113.1')
    await expect(enforceRateLimit(rejected, route, rule)).rejects.toMatchObject({
      statusCode: 429,
      message: 'Too many requests, try again in 60 seconds.',
    })
    expect(Number(rejected.res.headers.get('Retry-After'))).toBeGreaterThan(0)
  })

  it('tells how many minutes to wait for a long window', async () => {
    const route = nextRoute()
    const long = { limit: 1, window: 900 }
    await enforceRateLimit(event, route, long)
    await expect(enforceRateLimit(event, route, long)).rejects.toMatchObject({
      message: 'Too many requests, try again in 15 minutes.',
    })
  })

  it('logs the first breach once, not on every later request', async () => {
    const route = nextRoute()
    await hit(route, rule.limit)
    await enforceRateLimit(event, route, rule).catch(() => {})
    await enforceRateLimit(event, route, rule).catch(() => {})
    expect(logSpy).toHaveBeenCalledTimes(1)
    expect(logSpy.mock.calls[0]?.[0]).toBe('Rate limit exceeded')
  })

  it('bans at limit x banMultiplier and keeps rejecting inside the window', async () => {
    const route = nextRoute()
    const attempts = rule.limit * config.rateLimit.banMultiplier
    for (let i = 0; i < attempts; i++) await enforceRateLimit(event, route, rule).catch(() => {})

    expect(logSpy.mock.calls.map((call) => call[0])).toContain('Rate limit ban')

    // The window would have reset by now, the ban outlives it.
    vi.advanceTimersByTime((rule.window + 1) * 1000)
    await expect(enforceRateLimit(event, route, rule)).rejects.toMatchObject({ statusCode: 429 })
  })

  it('lets a banned caller back in once the ban expires', async () => {
    const route = nextRoute()
    const attempts = rule.limit * config.rateLimit.banMultiplier
    for (let i = 0; i < attempts; i++) await enforceRateLimit(event, route, rule).catch(() => {})

    vi.advanceTimersByTime((config.rateLimit.banSeconds + 1) * 1000)
    await expect(enforceRateLimit(event, route, rule)).resolves.toBeUndefined()
  })

  it('resets the counter after the window', async () => {
    const route = nextRoute()
    await hit(route, rule.limit)
    vi.advanceTimersByTime((rule.window + 1) * 1000)
    await expect(hit(route, rule.limit)).resolves.toBeUndefined()
  })

  it('counts each IP separately', async () => {
    const route = nextRoute()
    await hit(route, rule.limit)
    await expect(enforceRateLimit(ipEvent('198.51.100.7'), route, rule)).resolves.toBeUndefined()
  })

  it('counts every address of an IPv6 /64 together', async () => {
    const route = nextRoute()
    await hit(route, rule.limit, ipEvent('2001:db8:1:2::1'))
    await expect(
      enforceRateLimit(ipEvent('2001:db8:1:2:ffff:ffff:ffff:ffff'), route, rule),
    ).rejects.toMatchObject({ statusCode: 429 })
    await expect(enforceRateLimit(ipEvent('2001:db8:1:3::1'), route, rule)).resolves.toBeUndefined()
  })

  it('counts an IPv4-mapped address as its IPv4', async () => {
    const route = nextRoute()
    await hit(route, rule.limit, ipEvent('::ffff:203.0.113.9'))
    await expect(enforceRateLimit(ipEvent('203.0.113.9'), route, rule)).rejects.toMatchObject({
      statusCode: 429,
    })
  })

  it('counts a signed-in user by id, not by IP', async () => {
    const route = nextRoute()
    session.user = { id: 'user-1' }
    await hit(route, rule.limit, ipEvent('203.0.113.1'))
    // Same user, different IP: still over the limit.
    await expect(enforceRateLimit(ipEvent('198.51.100.7'), route, rule)).rejects.toMatchObject({
      statusCode: 429,
    })
  })
})

describe('rateLimitIP', () => {
  it.each([
    ['203.0.113.1', '203.0.113.1'],
    ['::ffff:203.0.113.1', '203.0.113.1'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:0001:0002::1', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
    ['64:ff9b::192.0.2.1', '64:ff9b:0:0::/64'],
    ['unknown', 'unknown'],
  ])('maps %s to %s', (ip, expected) => {
    expect(rateLimitIP(ip)).toBe(expected)
  })
})

describe('enforceAccountLimit', () => {
  it('counts one account across every client and ignores case', async () => {
    const account = `user${routeId++}@example.com`
    for (let i = 0; i < 10; i++) {
      await enforceAccountLimit(ipEvent(`198.51.100.${i}`), 'password', account)
    }
    await expect(
      enforceAccountLimit(ipEvent('203.0.113.200'), 'password', ` ${account.toUpperCase()}`),
    ).rejects.toMatchObject({ statusCode: 429 })
  })

  it('keeps separate counts per kind and per account', async () => {
    const account = `user${routeId++}@example.com`
    for (let i = 0; i < 5; i++) await enforceAccountLimit(event, 'otpSend', account)
    await expect(enforceAccountLimit(event, 'otpSend', account)).rejects.toMatchObject({
      statusCode: 429,
    })
    await expect(enforceAccountLimit(event, 'otpVerify', account)).resolves.toBeUndefined()
    await expect(enforceAccountLimit(event, 'otpSend', `x${account}`)).resolves.toBeUndefined()
  })

  it('never bans, so the owner can sign in once the window ends', async () => {
    const account = `user${routeId++}@example.com`
    for (let i = 0; i < 100; i++) {
      await enforceAccountLimit(event, 'password', account).catch(() => {})
    }
    vi.setSystemTime(Date.now() + 901 * 1000)
    await expect(enforceAccountLimit(event, 'password', account)).resolves.toBeUndefined()
  })
})

describe('enforceOTPEmailCap', () => {
  // The cap has one shared key, so each test starts in a window no earlier test touched
  let windows = 0
  beforeEach(() => {
    vi.setSystemTime(Date.now() + ++windows * 2 * 3600 * 1000)
    setConfig({ rateLimit: { ...config.rateLimit, otpEmailsPerHour: 3 } })
  })

  it('counts every client together and rejects past the cap', async () => {
    for (let i = 0; i < 3; i++) await enforceOTPEmailCap(ipEvent(`198.51.100.${i}`))
    await expect(enforceOTPEmailCap(ipEvent('203.0.113.9'))).rejects.toMatchObject({
      statusCode: 429,
    })
  })

  it('never bans, so emails resume once the hour ends', async () => {
    for (let i = 0; i < 50; i++) await enforceOTPEmailCap(event).catch(() => {})
    vi.setSystemTime(Date.now() + 3601 * 1000)
    await expect(enforceOTPEmailCap(event)).resolves.toBeUndefined()
  })

  it('does nothing when set to 0', async () => {
    setConfig({ rateLimit: { ...config.rateLimit, otpEmailsPerHour: 0 } })
    for (let i = 0; i < 10; i++) await enforceOTPEmailCap(event)
  })
})

describe('failed sign-ins', () => {
  // One module-level map: each test uses its own client
  let client = 0
  const nextClient = () => ipEvent(`198.18.0.${client++}`)

  it('refuses a client after 20 failures, until the hour ends', async () => {
    const ev = nextClient()
    for (let i = 0; i < 19; i++) await recordFailedAuth(ev)
    expect(() => checkFailedAuth(ev)).not.toThrow()
    await recordFailedAuth(ev)
    expect(() => checkFailedAuth(ev)).toThrow(expect.objectContaining({ statusCode: 429 }))
    expect(logSpy).toHaveBeenCalledWith('Too many failed sign-ins', expect.anything())

    vi.setSystemTime(Date.now() + 3601 * 1000)
    expect(() => checkFailedAuth(ev)).not.toThrow()
  })

  it('counts each client on its own', async () => {
    const ev = nextClient()
    for (let i = 0; i < 20; i++) await recordFailedAuth(ev)
    expect(() => checkFailedAuth(nextClient())).not.toThrow()
  })

  it('does nothing when the limit is 0', async () => {
    setConfig({ rateLimit: { ...config.rateLimit, failedAuth: { limit: 0, window: 3600 } } })
    const ev = nextClient()
    for (let i = 0; i < 30; i++) await recordFailedAuth(ev)
    expect(() => checkFailedAuth(ev)).not.toThrow()
  })
})
