import { createError, defineEventHandler, readValidatedBody } from 'nuxt/server'
import { useKV } from 'nitro/kv'
import { z } from 'zod'
import { verify } from 'otplib'
import type { RequestEvent } from 'nuxt/server'
import { verifyOTP } from '../otp/verify.post'

const verifying = new Set<string>()

export async function checkTOTP(userId: string, secret: string, token: string) {
  if (verifying.has(userId)) {
    throw createError({ status: 429, message: 'Verification already in progress.' })
  }
  verifying.add(userId)
  try {
    const storage = useKV('auth')
    const key = `totp-step:${userId}`
    const lastStep = (await storage.getItem<number>(key)) ?? undefined
    const result = await verify({ secret, token, afterTimeStep: lastStep })
    if (!result.valid || !('timeStep' in result)) return false
    await storage.setItem(key, result.timeStep)
    return true
  } finally {
    verifying.delete(userId)
  }
}

export async function verifyFirstFactor(
  event: RequestEvent,
  email: string,
  { password, otp }: { password?: string; otp?: string },
) {
  if (!otp && !password) {
    throw createError({
      status: 400,
      message: 'Missing required fields',
    })
  }

  const user = await findAuthUserByEmail(email)

  if (otp) {
    await verifyOTP(event, email, otp, false)
    return user
  }

  await enforceAccountLimit(event, 'password', email)
  if (!user?.password || !(await verifyPassword(user.password, password!))) {
    if (!user?.password) await hashPassword(password!)
    await recordFailedAuth(event)
    throw createError({ status: 400, message: 'Invalid password.' })
  }

  return user
}

export default defineEventHandler(async (event) => {
  const { email, password, otp, token } = await readValidatedBody(
    event,
    z.object({
      email: emailSchema,
      password: passwordSchema().optional(),
      otp: otpSchema.optional(),
      token: z.string().length(6),
    }).parse,
  )

  const user = await verifyFirstFactor(event, email, { password, otp })

  if (!user?.totp) {
    throw createError({ status: 400, message: 'TOTP is not enabled.' })
  }

  await enforceRateLimit(event, 'totp', { limit: 10, window: 86400, noBan: true }, user.id)

  if (await checkTOTP(user.id, user.totp, token)) {
    if (otp) await useKV('auth').removeItem(email)
    await setSession(event, user)
  } else {
    await recordFailedAuth(event)
    throw createError({ status: 400, message: 'Invalid TOTP.' })
  }
})
