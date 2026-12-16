import { describe, it, expect, beforeEach } from 'vitest'
import { getRequestLocale } from '#server-utils/locale'
import { resetTestState, setConfig } from '../setup'

function request({ cookie, acceptLanguage }: { cookie?: string; acceptLanguage?: string } = {}) {
  return {
    cookies: cookie ? { 'user-locale': cookie } : {},
    headers: { 'accept-language': acceptLanguage },
  } as any
}

describe('getRequestLocale', () => {
  beforeEach(() => {
    resetTestState()
    setConfig({
      public: {
        i18n: {
          locales: [{ code: 'en' }, { code: 'fr' }],
          defaultLocale: 'en',
          detectBrowserLanguage: { cookieKey: 'user-locale' },
        },
      },
    })
    ;(globalThis as any).getRequestHeader = (event: any, name: string) => event.headers[name]
  })

  it('prefers the locale cookie', () => {
    expect(getRequestLocale(request({ cookie: 'fr', acceptLanguage: 'en' }))).toBe('fr')
  })

  it('ignores a cookie for a locale that is not enabled', () => {
    expect(getRequestLocale(request({ cookie: 'de', acceptLanguage: 'fr' }))).toBe('fr')
  })

  it('takes the best enabled match from Accept-Language', () => {
    expect(getRequestLocale(request({ acceptLanguage: 'de-CH, fr-CH;q=0.9, en;q=0.8' }))).toBe('fr')
    expect(getRequestLocale(request({ acceptLanguage: 'en;q=0.5, fr; q=0.7' }))).toBe('fr')
  })

  it('falls back to the default locale', () => {
    expect(getRequestLocale(request({ acceptLanguage: 'de, it;q=0.5' }))).toBe('en')
    expect(getRequestLocale(request())).toBe('en')
  })

  it('uses only the default when browser detection is off', () => {
    setConfig({
      public: {
        i18n: { locales: ['en', 'fr'], defaultLocale: 'en', detectBrowserLanguage: false },
      },
    })
    expect(getRequestLocale(request({ cookie: 'fr', acceptLanguage: 'fr' }))).toBe('en')
  })
})
