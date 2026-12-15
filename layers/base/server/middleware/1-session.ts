import { defineEventHandler, getCookie } from 'nuxt/server'
import type { RequestEvent } from 'nuxt/server'

export default defineEventHandler(async (event) => {
  const existingToken = getCookie(event, 'refresh_token')
  const session = await getUserSession(event)
  if (session.user) return checkSession(event, session, existingToken)
  if (!existingToken) return

  try {
    const { user } = await verifyRefreshToken(event)

    const sessionData = await setSession(event, user, { refresh: false })
    session.user = sessionData?.user // to update the session on SSR
    await updateLastActive(user.id)
  } catch {}
})

// The sealed cookie stays valid until session.maxAge, so it is only trusted while its refresh
// token is. Revoking a token applies at once on this instance; other changes, such as deleting the
// user or changing their role, apply within a minute (the getTokenUser cache)
async function checkSession(
  event: RequestEvent,
  session: Awaited<ReturnType<typeof getUserSession>>,
  token?: string,
) {
  const user = token ? await getTokenUser(token) : null
  if (user?.id !== session.user!.id) {
    // Leaves the refresh cookie: it may have just been rotated by another request
    await replaceUserSession(event, { authenticatedAt: 0 })
    delete session.user
    return
  }
  if (
    (user.role || 'user') !== session.user!.role ||
    (user.email ?? undefined) !== session.user!.email
  ) {
    const sessionData = await setSession(event, user, { refresh: false })
    session.user = sessionData?.user
  }
}
