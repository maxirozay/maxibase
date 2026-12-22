import { describe, it, expect, beforeEach, vi } from 'vitest'
import { resetTestState, setConfig, config } from '../setup'

let render: (html: any, context: any) => void
vi.hoisted(() =>
  Object.assign(globalThis, {
    useServerHooks: () => ({ hook: (_name: string, fn: typeof render) => (render = fn) }),
  }),
)
const { default: plugin, addScriptNonce } = await import('../../layers/base/server/plugins/csp')

const page = () => ({
  head: ['<script type="importmap">{}</script><script type="module" src="/_nuxt/a.js"></script>'],
  bodyPrepend: [],
  bodyAppend: ['<script>window.__NUXT__={}</script>'],
})
const renderPage = () => {
  const html = page()
  const event = { res: { headers: new Headers() } }
  render(html, { event })
  return { html, csp: event.res.headers.get('Content-Security-Policy') }
}

beforeEach(() => {
  resetTestState()
  setConfig({ csp: { enabled: true, scriptSrc: '' } })
  ;(plugin as any)()
})

describe('CSP', () => {
  it('gives every script the nonce of the header', () => {
    const { html, csp } = renderPage()
    const nonce = csp!.match(/'nonce-([^']+)'/)![1]
    const scripts = [...html.head, ...html.bodyAppend].join('').match(/<script[^>]*>/g)!
    expect(scripts).toHaveLength(3)
    for (const tag of scripts) expect(tag).toContain(`nonce="${nonce}"`)
    expect(csp).toBe(`script-src 'self' 'nonce-${nonce}'; object-src 'none'; base-uri 'self'`)
  })

  it('uses a new nonce for each page', () => {
    expect(renderPage().csp).not.toBe(renderPage().csp)
  })

  it('adds the configured script origins', () => {
    config.csp.scriptSrc = 'https://js.stripe.com'
    expect(renderPage().csp).toMatch(/'nonce-[^']+' https:\/\/js\.stripe\.com; object-src/)
  })

  it('sends no header when turned off', () => {
    config.csp.enabled = false
    const { html, csp } = renderPage()
    expect(csp).toBeNull()
    expect(html.head[0]).not.toContain('nonce')
  })

  it('marks script tags only', () => {
    expect(addScriptNonce(['<style></style><scripts-list></scripts-list>'], 'n')).toEqual([
      '<style></style><scripts-list></scripts-list>',
    ])
  })
})
