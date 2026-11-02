import { createError, defineEventHandler, readValidatedBody, useRuntimeConfig } from 'nuxt/server'
import { useKV } from 'nitro/kv'
import { z } from 'zod'
import type { RequestEvent } from 'nuxt/server'
import type { OTP } from './get.post'

const bodySchema = z.object({
  email: emailSchema,
  otp: otpSchema,
  sameBrowser: z.boolean().optional(),
})

export default defineEventHandler(async (event) => {
  const { email, otp, sameBrowser } = await readValidatedBody(event, bodySchema.parse)
  if (sameBrowser) await requireSameBrowser(event, email)

  const existing = await findAuthUserByEmail(email, { withCredentials: true })
  if (existing) requireSecondFactor(existing)

  await verifyOTP(email, otp)

  const user = existing ?? (await signUp(event, email))
  requireSecondFactor(user) // an anonymous account can already have a TOTP
  return setSession(event, user)
})

async function requireSameBrowser(event: RequestEvent, email: string) {
  const { id } = await getUserSession(event)
  const record = await useKV('auth').getItem<OTP>(email)
  if (id && record?.sessionId === id) return
  throw createError({ status: 409, message: 'Confirm sign-in.' })
}

async function signUp(event: RequestEvent, email: string) {
  const session = await getUserSession(event)
  if (session?.user?.isAnonymous) return setAuthUserEmail(session.user.id, email)
  if (useRuntimeConfig().autoSignup) return createAuthUser(event, { email })
  throw createError({ status: 404, message: 'User not found' })
}

const MAX_OTP_ATTEMPTS = 3

const verifying = new Set<string>()

export async function verifyOTP(email: string, otp: string, consume = true): Promise<void> {
  if (verifying.has(email)) {
    throw createError({ status: 429, message: 'Verification already in progress.' })
  }
  verifying.add(email)
  try {
    await checkOTP(email, otp, consume)
  } finally {
    verifying.delete(email)
  }
}

async function checkOTP(email: string, otp: string, consume: boolean) {
  const storage = useKV('auth')
  const record = await storage.getItem<OTP>(email)
  if (!record) {
    throw createError({ status: 400, message: 'Request a new OTP.' })
  }
  if (
    Date.now() > record.sentAt + useRuntimeConfig().otp.maxAge * 1000 ||
    record.attempts >= MAX_OTP_ATTEMPTS
  ) {
    await storage.removeItem(email)
    throw createError({ status: 400, message: 'Request a new OTP.' })
  }

  record.attempts++
  await storage.setItem(email, record)

  const hash = otp.length > 6 ? record.token : record.otp
  if (!hash || !(await verifyPassword(hash, otp))) {
    throw createError({ status: 400, message: 'Invalid OTP.' })
  }
  if (consume) await storage.removeItem(email)
}
