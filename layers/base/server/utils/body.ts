import type { H3Event } from 'h3'

export function requireBodySize(event: H3Event, maxBytes: number) {
  const length = Number(getRequestHeader(event, 'content-length'))
  if (!length) throw createError({ status: 411, message: 'Content-Length required' })
  if (length > maxBytes) throw createError({ status: 413, message: 'Request too large' })
}
