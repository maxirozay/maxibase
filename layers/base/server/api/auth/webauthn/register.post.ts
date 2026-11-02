import { createError, defineEventHandler } from 'nuxt/server'
import { useKV } from 'nitro/kv'
import { z } from 'zod'
import { authCredentials } from '#server/database/schema'

const registerHandler = defineWebAuthnRegisterEventHandler({
  async storeChallenge(event, challenge, attemptId) {
    await useKV('auth').setItem(`attempt:${attemptId}`, challenge)
  },
  async getChallenge(event, attemptId) {
    const challenge = await useKV('auth').getItem(`attempt:${attemptId}`)

    await useKV('auth').removeItem(`attempt:${attemptId}`)

    if (!challenge) throw createError({ status: 400, message: 'Challenge expired' })

    return challenge as string
  },
  async getOptions(event) {
    const user = await requireAuthUser(event)
    return {
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: passkeyUserVerification(user),
      },
    }
  },
  async validateUser(userBody, event) {
    const session = await requireUserSession(event)
    const parsed = z
      .object({
        userName: emailSchema,
      })
      .safeParse(userBody)

    if (!parsed.success || !session.user?.email || session.user.email !== parsed.data.userName) {
      throw createError({ status: 400, message: 'Email incorrect' })
    }

    return parsed.data
  },
  async onSuccess(event, { credential, registrationInfo }) {
    requireUserVerification(registrationInfo.userVerified, await requireAuthUser(event))

    const session = await requireUserSession(event)
    await db.insert(authCredentials).values({
      name: new Date().toISOString().substring(0, 10),
      userId: session.user.id,
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      backedUp: credential.backedUp,
      transports: credential.transports as any[],
    })
    await setSession(event, session.user, { refresh: false }) // refresh requiresMfaSetup
  },
})

export default defineEventHandler(async (event) => {
  await requireRecentAuth(event)
  return registerHandler(event)
})
