import { createError, getRequestHeader } from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'

export function requireBodySize(event: RequestEvent, maxBytes: number) {
  const length = Number(getRequestHeader(event, 'content-length'))
  if (!length) throw createError({ status: 411, message: 'Content-Length required' })
  if (length > maxBytes) throw createError({ status: 413, message: 'Request too large' })
}
