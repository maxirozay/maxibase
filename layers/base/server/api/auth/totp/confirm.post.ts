import { createError, defineEventHandler, readValidatedBody } from 'nuxt/server'
import { eq } from 'drizzle-orm'
import { authUsers } from '#server/database/schema'
import { z } from 'zod'
import { checkTOTP } from './verify.post'

const bodySchema = z.object({
  secret: z.string().min(32).max(64), // generateSecret gives 32 base32 characters
  token: z.string().length(6),
})

export default defineEventHandler(async (event) => {
  const { secret, token } = await readValidatedBody(event, bodySchema.parse)

  const { user } = await requireRecentAuth(event)

  if (await checkTOTP(user.id, secret, token)) {
    await db.update(authUsers).set({ totp: secret }).where(eq(authUsers.id, user.id))
    await setSession(event, user, { refresh: false }) // refresh requiresMfaSetup
    await reportSecondFactorChange(event, 'added', 'TOTP')
  } else throw createError({ status: 400, message: 'Invalid code.' })
})
