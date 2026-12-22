import { randomBytes } from 'crypto'
import { definePlugin } from 'nitro'
import { useRuntimeConfig, useServerHooks } from 'nuxt/server'

// Only scripts carrying this page's nonce run, so an injected <script> or onclick does nothing
export function addScriptNonce(chunks: string[], nonce: string) {
  return chunks.map((chunk) => chunk.replace(/<script(?=[\s>])/g, `<script nonce="${nonce}"`))
}

export default definePlugin(() => {
  if (import.meta.dev || import.meta.prerender) return

  useServerHooks().hook('render:html', (html, { event }) => {
    const { enabled, scriptSrc } = useRuntimeConfig().csp
    if (!enabled) return

    const nonce = randomBytes(16).toString('base64')
    html.head = addScriptNonce(html.head, nonce)
    html.bodyPrepend = addScriptNonce(html.bodyPrepend, nonce)
    html.bodyAppend = addScriptNonce(html.bodyAppend, nonce)
    event.res.headers.set(
      'Content-Security-Policy',
      `script-src 'self' 'nonce-${nonce}' ${scriptSrc}`.trim() +
        "; object-src 'none'; base-uri 'self'",
    )
  })
})
