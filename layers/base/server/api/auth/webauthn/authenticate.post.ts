import { createError } from 'nuxt/server'
import { eq } from 'drizzle-orm'
import { authUsers, authCredentials } from '#server/database/schema'

export default defineWebAuthnAuthenticateEventHandler({
  ...webAuthnChallengeStore,
  async getOptions(event, body) {
    if (!body?.userName) return { userVerification: 'required' }
    const user = await findAuthUserByEmail(body.userName)
    return { userVerification: passkeyUserVerification(user) }
  },
  async allowCredentials(event, userName) {
    const user = await findAuthUserByEmail(userName, { withCredentials: true })
    return (user?.credentials ?? []).map(({ id, transports }) => ({
      id,
      transports,
    }))
  },
  async getCredential(event, credentialId) {
    const credential = await db.query.authCredentials.findFirst({
      where: {
        id: credentialId,
      },
    })

    if (!credential) throw createError({ status: 400, message: 'Credential not found' })
    return credential
  },
  async onSuccess(event, { credential, authenticationInfo }) {
    const user = await db
      .select()
      .from(authUsers)
      .where(eq(authUsers.id, credential.userId as string))
      .then((result) => result[0])
    requireUserVerification(authenticationInfo.userVerified, user)

    // the next assertion must report a higher counter, which exposes a cloned authenticator
    await db
      .update(authCredentials)
      .set({ counter: authenticationInfo.newCounter })
      .where(eq(authCredentials.id, credential.id))

    await setSession(event, user!)
  },
})
