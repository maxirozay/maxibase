import { createError, defineEventHandler, readValidatedBody } from 'nuxt/server'
import { z } from 'zod'
import type { RequestEvent } from 'nuxt/server'

async function badCredentials(event: RequestEvent) {
  await recordFailedAuth(event)
  return createError({
    status: 401,
    message: 'Bad credentials',
  })
}

export default defineEventHandler(async (event) => {
  const { email, password } = await readValidatedBody(
    event,
    z.object({
      email: emailSchema,
      password: passwordSchema(),
    }).parse,
  )

  await enforceAccountLimit(event, 'password', email)

  const user = await findAuthUserByEmail(email, { withCredentials: true })

  if (!user?.password) {
    // Burn comparable time so the timing does not leak what the status hides.
    await hashPassword(password)
    throw await badCredentials(event)
  }

  if (!(await verifyPassword(user.password, password))) {
    throw await badCredentials(event)
  }

  requireSecondFactor(user)

  return setSession(event, user)
})
