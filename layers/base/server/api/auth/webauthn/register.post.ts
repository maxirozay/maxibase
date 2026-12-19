import { createError, defineEventHandler } from 'nuxt/server'
import { z } from 'zod'
import { authCredentials } from '#server/database/schema'

const registerHandler = defineWebAuthnRegisterEventHandler({
  ...webAuthnChallengeStore,
  async getOptions(event) {
    const user = await requireAuthUser(event)
    return {
      // ES256 and RS256 until Proton Pass can sign in with ML-DSA: https://github.com/ProtonMail/WebClients/issues/565
      supportedAlgorithmIDs: [-7, -257],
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
      name: await getPasskeyName(registrationInfo.aaguid),
      userId: session.user.id,
      id: credential.id,
      publicKey: credential.publicKey,
      counter: credential.counter,
      backedUp: credential.backedUp,
      transports: credential.transports ?? [],
    })
    await setSession(event, session.user, { refresh: false }) // refresh requiresMfaSetup
    await reportSecondFactorChange(event, 'added', 'Passkey')
  },
})

export default defineEventHandler(async (event) => {
  await requireRecentAuth(event)
  return registerHandler(event)
})
