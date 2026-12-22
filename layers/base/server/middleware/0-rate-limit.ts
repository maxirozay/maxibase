import { defineEventHandler, useRuntimeConfig } from 'nuxt/server'
import type { RateLimitRule } from '../utils/rateLimit'

const AUTH_ATTEMPT_ROUTES = [
  '/api/auth/password',
  '/api/auth/otp/verify',
  '/api/auth/totp/verify',
  '/api/auth/recovery/verify',
  '/api/auth/email/verify',
]

export default defineEventHandler(async (event) => {
  const config = useRuntimeConfig()
  if (!config.rateLimit.enabled) return

  const path = event.url.pathname
  if (AUTH_ATTEMPT_ROUTES.some((route) => path.startsWith(route))) checkFailedAuth(event)
  const routes = config.rateLimit.routes as Record<string, RateLimitRule>

  let matchedRoute = ''
  let matchedRule: RateLimitRule | undefined
  for (const [route, rule] of Object.entries(routes)) {
    if ((path === route || path.startsWith(route + '/')) && route.length > matchedRoute.length) {
      matchedRoute = route
      matchedRule = rule
    }
  }
  if (!matchedRule) return

  await enforceRateLimit(event, matchedRoute, matchedRule)
})
