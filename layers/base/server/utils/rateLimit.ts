import { createError, useRuntimeConfig } from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'
import { isIPv6 } from 'node:net'

export interface RateLimitRule {
  limit: number // max requests per window
  window: number // window duration in seconds
  noBan?: boolean
}

interface RateLimitEntry {
  count: number
  resetAt: number
  bannedUntil: number
}

const entries = new Map<string, RateLimitEntry>()

const SWEEP_INTERVAL = 10 * 60 * 1000
setInterval(() => {
  const now = Date.now()
  for (const [key, entry] of entries) {
    if (now > entry.resetAt && now > entry.bannedUntil) entries.delete(key)
  }
}, SWEEP_INTERVAL).unref?.()

async function getId(event: RequestEvent): Promise<string> {
  const { user } = await getUserSession(event)
  if (user) return user.id
  return rateLimitIP(getClientIP(event))
}

// An IPv6 client usually holds a whole /64, so counting single addresses would let it rotate
// through 2^64 of them. Count the /64 instead, and IPv4-mapped addresses as their IPv4.
export function rateLimitIP(ip: string): string {
  const address = ip.split('%')[0]!.toLowerCase() // drop the zone id
  if (!isIPv6(address)) return ip

  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return mapped[1]!

  // an embedded IPv4 tail fills the last two groups
  const toGroups = (part: string) =>
    part ? part.split(':').flatMap((group) => (group.includes('.') ? ['0', '0'] : [group])) : []
  const [head = '', tail] = address.split('::')
  let groups = toGroups(head)
  if (tail !== undefined) {
    const tailGroups = toGroups(tail)
    groups = [...groups, ...Array(8 - groups.length - tailGroups.length).fill('0'), ...tailGroups]
  }
  return `${groups
    .slice(0, 4)
    .map((group) => parseInt(group, 16).toString(16))
    .join(':')}::/64`
}

export async function enforceRateLimit(
  event: RequestEvent,
  route: string,
  rule: RateLimitRule,
  id?: string,
) {
  const config = useRuntimeConfig()
  id ??= await getId(event)
  const key = `${route}:${id}`
  const now = Date.now()

  let entry = entries.get(key)

  if (entry && entry.bannedUntil > now) {
    throw tooManyRequests(event, entry.bannedUntil - now)
  }

  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + rule.window * 1000, bannedUntil: 0 }
    entries.set(key, entry)
  }

  entry.count++
  if (entry.count <= rule.limit) return

  if (!rule.noBan && entry.count === rule.limit * config.rateLimit.banMultiplier) {
    entry.bannedUntil = now + config.rateLimit.banSeconds * 1000
    await log('Rate limit ban', { origin: route, type: 'security', event }).catch(() => {})
    throw tooManyRequests(event, entry.bannedUntil - now)
  }

  if (entry.count === rule.limit + 1) {
    await log('Rate limit exceeded', { origin: route, type: 'security', event }).catch(() => {})
  }

  throw tooManyRequests(event, entry.resetAt - now)
}

// Per account, on top of the per-client limits, so many IPs cannot share the guesses.
// Anyone can hit them for any email, so they never ban: that would lock the owner out
const ACCOUNT_LIMITS = {
  password: { limit: 10, window: 900, noBan: true },
  otpSend: { limit: 5, window: 3600, noBan: true },
  otpVerify: { limit: 10, window: 900, noBan: true },
} satisfies Record<string, RateLimitRule>

export function enforceAccountLimit(
  event: RequestEvent,
  kind: keyof typeof ACCOUNT_LIMITS,
  account: string,
) {
  return enforceRateLimit(
    event,
    `account:${kind}`,
    ACCOUNT_LIMITS[kind],
    account.trim().toLowerCase(),
  )
}

export function enforceOTPEmailCap(event: RequestEvent) {
  const limit = useRuntimeConfig().rateLimit.otpEmailsPerHour
  if (!limit) return
  return enforceRateLimit(event, 'global:otpEmail', { limit, window: 3600, noBan: true }, 'all')
}

function failedAuthKey(event: RequestEvent) {
  return `failedAuth:${rateLimitIP(getClientIP(event))}`
}

export function checkFailedAuth(event: RequestEvent) {
  const { limit } = useRuntimeConfig().rateLimit.failedAuth
  const entry = entries.get(failedAuthKey(event))
  if (limit && entry && entry.count >= limit && Date.now() <= entry.resetAt) {
    throw tooManyRequests(event, entry.resetAt - Date.now())
  }
}

export async function recordFailedAuth(event: RequestEvent) {
  const { limit, window } = useRuntimeConfig().rateLimit.failedAuth
  if (!limit) return
  const key = failedAuthKey(event)
  const now = Date.now()
  let entry = entries.get(key)
  if (!entry || now > entry.resetAt) {
    entry = { count: 0, resetAt: now + window * 1000, bannedUntil: 0 }
    entries.set(key, entry)
  }
  entry.count++
  if (entry.count === limit) {
    await log('Too many failed sign-ins', { type: 'security', event }).catch(() => {})
  }
}

function tooManyRequests(event: RequestEvent, retryAfterMS: number) {
  const seconds = Math.ceil(retryAfterMS / 1000)
  event.res.headers.set('Retry-After', String(seconds))
  const wait = seconds <= 60 ? `${seconds} seconds` : `${Math.ceil(seconds / 60)} minutes`
  return createError({
    status: 429,
    message: `Too many requests, try again in ${wait}.`,
  })
}
