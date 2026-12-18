import { createHmac } from 'crypto'
import { deriveSecret, getRequestHeader, getRequestIP, useRuntimeConfig } from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'

export function getClientIP(event: RequestEvent): string {
  const { trustedProxies } = useRuntimeConfig().rateLimit

  // A client can send any x-forwarded-for it likes, so only the entries appended by our own
  // proxies can be trusted. Those are the rightmost ones: count back past them to the real client.
  if (trustedProxies > 0) {
    const forwarded = (getRequestHeader(event, 'x-forwarded-for') || '').split(',')
    const clientIP = forwarded[forwarded.length - trustedProxies]?.trim()
    if (clientIP) return clientIP
  }

  return getRequestIP(event) || 'unknown'
}

// Without storeIp, the start of the IP and a keyed hash, to compare two of them: 198.51.#a1b2c3d4e5f6
export async function getStoredIP(event: RequestEvent) {
  const ip = getClientIP(event)
  if (useRuntimeConfig().storeIp) return ip
  const network = rateLimitIP(ip)
  const start = network.match(/^\w+[.:]\w+[.:]/)?.[0] ?? ''
  const secret = await deriveSecret('maxibase:ip')
  const hash = createHmac('sha256', secret).update(network).digest('hex')
  return `${start}#${hash.slice(0, 12)}`
}
