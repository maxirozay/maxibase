import { getCookie, getRequestHeader, useRuntimeConfig } from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'

type LocaleOption = string | { code: string }

// Pages get their locale from the URL. An API request has only the locale cookie and the
// browser's Accept-Language: the cookie wins, then the best enabled match, else the default.
export function getRequestLocale(event: RequestEvent): string {
  const { locales, defaultLocale, detectBrowserLanguage } = useRuntimeConfig().public.i18n
  const codes = (locales as LocaleOption[]).map((locale) =>
    typeof locale === 'string' ? locale : locale.code,
  )
  const fallback = defaultLocale || codes[0] || 'en'
  // false when a project turns detection off, the generated type misses that case
  const detection = detectBrowserLanguage as false | { cookieKey?: string }
  if (!detection) return fallback

  const cookie = detection.cookieKey && getCookie(event, detection.cookieKey)
  if (cookie && codes.includes(cookie)) return cookie

  const accepted = (getRequestHeader(event, 'accept-language') ?? '')
    .split(',')
    .map((part) => {
      const [tag = '', q] = part.trim().split(/\s*;\s*q=/)
      return { tag: tag.toLowerCase(), q: q === undefined ? 1 : Number(q) }
    })
    .filter(({ tag, q }) => tag && q > 0)
    .sort((a, b) => b.q - a.q)
  for (const { tag } of accepted) {
    const code =
      codes.find((c) => c.toLowerCase() === tag) ??
      codes.find((c) => c.toLowerCase() === tag.split('-')[0])
    if (code) return code
  }
  return fallback
}
