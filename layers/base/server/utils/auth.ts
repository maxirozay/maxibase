import { auth, logs, refreshTokens } from '#server/database/schema'
import { and, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'crypto'
import type { H3Event } from 'h3'

type AuthUser = typeof auth.$inferSelect
type SessionUser = Pick<AuthUser, 'id'> & Partial<Pick<AuthUser, 'email' | 'role' | 'locale'>>

export async function mfaSetupFlag(user: SessionUser) {
  const config = useRuntimeConfig()
  if (!config.forceMfa || !user.email) return

  const row = await db.query.auth.findFirst({
    where: { id: user.id },
    with: { credentials: true },
  })
  return { requiresMfaSetup: !row?.totp && !row?.credentials.length }
}

type SecondFactorUser = Pick<AuthUser, 'totp'> & { credentials?: unknown[] }

export function getSecondFactor(user: SecondFactorUser) {
  if (user.totp) return 'TOTP'
  if (useRuntimeConfig().forceMfa && user.credentials?.length) return 'Passkey'
}

export function requireSecondFactor(user: SecondFactorUser) {
  const factor = getSecondFactor(user)
  if (factor) {
    throw createError({
      status: 401,
      message: `${factor} required`,
    })
  }
}

function needsUserVerification(user?: Pick<AuthUser, 'totp'> | null) {
  return useRuntimeConfig().forceMfa || !!user?.totp
}

export function passkeyUserVerification(user?: Pick<AuthUser, 'totp'> | null) {
  return needsUserVerification(user) ? 'required' : 'preferred'
}

export function requireUserVerification(
  userVerified: boolean,
  user?: Pick<AuthUser, 'totp'> | null,
) {
  if (needsUserVerification(user) && !userVerified) {
    throw createError({
      status: 400,
      message: 'Set a PIN on your security key to use it.',
    })
  }
}

export async function createAuth(user: Pick<AuthUser, 'email'>, event: H3Event) {
  const insertedUsers = await db
    .insert(auth)
    .values({
      email: user.email?.trim().toLowerCase(),
      locale: event && useLocaleServerMiddleware(event).current,
    })
    .returning()
  if (!insertedUsers[0]) {
    throw createError({
      status: 500,
      message: 'User creation failed',
    })
  }
  return insertedUsers[0]
}

export async function upgradeAnonymousAuth(user: Pick<AuthUser, 'id' | 'email'>) {
  const updatedUsers = await db
    .update(auth)
    .set({
      email: user.email?.trim().toLowerCase(),
    })
    .where(and(eq(auth.id, user.id), isNull(auth.email)))
    .returning()
  if (!updatedUsers[0]) {
    throw createError({
      status: 409,
      message: 'This account already has an email.',
    })
  }
  await revokeAllUserTokens(user.id)
  return updatedUsers[0]
}

export async function getAuth(event: H3Event, email?: string, credentials = false) {
  const id = email ? undefined : (await getUserSession(event)).user?.id
  // an undefined filter is dropped by drizzle, which would match an arbitrary user
  if (!email && !id) {
    throw createError({
      status: 401,
      message: 'Not authenticated',
    })
  }

  const where = email ? { email: email.trim().toLowerCase() } : { id }
  const user = await db.query.auth.findFirst({
    where,
    with: {
      credentials,
    },
  })
  if (!user) {
    throw createError({
      status: 404,
      message: 'User not found',
    })
  }
  return user
}

// refresh: false keeps the refresh token and authenticatedAt, to update the session data only
export async function setSession(event: H3Event, user: SessionUser, { refresh = true } = {}) {
  if (refresh) {
    if (useRuntimeConfig().session.unique) {
      await revokeAllUserTokens(user.id)
    } else {
      const existingToken = getCookie(event, 'refresh_token')
      if (existingToken) {
        await revokeRefreshToken(existingToken)
      }
    }
    await createRefreshToken(user.id, event)
  }

  const sessionMaxAge = useRuntimeConfig().session.maxAge
  const authenticatedAt = refresh
    ? Date.now()
    : ((await getUserSession(event)).authenticatedAt ?? 0)

  // replace, not set: setUserSession merges with defu, so an absent
  // requiresMfaSetup would never clear a previously flagged session
  const session = await replaceUserSession(event, {
    user: {
      id: user.id,
      email: user.email?.trim().toLowerCase() ?? undefined,
      role: user.role || 'user',
      isAnonymous: !user.email,
      ...(await mfaSetupFlag(user)),
    },
    authenticatedAt,
    expiresAt: sessionMaxAge ? Date.now() + sessionMaxAge * 1000 : undefined,
  })

  if (refresh && user.role === 'admin') await logAdminSignIn(event, user)
  return session
}

async function logAdminSignIn(event: H3Event, user: SessionUser) {
  const ip = getClientIP(event)
  const [known] = await db
    .select({ id: logs.id })
    .from(logs)
    .where(
      and(eq(logs.userId, user.id), eq(logs.summary, 'Admin signed in'), eq(logs.ipAddress, ip)),
    )
    .limit(1)
  await log('Admin signed in', { type: 'security', event })

  if (known || !user.email) return
  const userAgent = getRequestHeader(event, 'user-agent') ?? '-'
  const { retentionDays } = useRuntimeConfig().logs
  sendEmailTemplate(
    'newSignIn',
    user.locale ?? 'en',
    { ip, userAgent, retentionDays },
    user.email,
  ).catch((error) => console.error('New sign-in email not sent', error))
}

export async function requireRecentAuth(event: H3Event) {
  const session = await requireUserSession(event)

  if (session.user.isAnonymous) {
    const [user] = await db
      .select({ email: auth.email })
      .from(auth)
      .where(eq(auth.id, session.user.id))
    if (user && !user.email) return session
  }

  const maxAge = useRuntimeConfig().public.recentAuth.maxAge * 1000
  if (!session.authenticatedAt || Date.now() - session.authenticatedAt > maxAge) {
    throw createError({
      status: 403,
      statusText: 'reauth_required',
      message: 'Please verify your identity again to continue.',
    })
  }

  return session
}

export function generateRefreshToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashRefreshToken(token: string) {
  return createHash('sha256').update(token).digest('base64url')
}

export async function updateLastActive(userId: string) {
  await db
    .update(auth)
    .set({ lastActiveOn: sql`current_date` })
    .where(and(eq(auth.id, userId), lt(auth.lastActiveOn, sql`current_date`)))
}

export async function cleanInactiveUsers() {
  const { retentionDays, warningDays } = useRuntimeConfig().inactiveUsers
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    throw new Error(`Inactive users: invalid retentionDays ${JSON.stringify(retentionDays)}`)
  }
  const inactive = lt(auth.lastActiveOn, sql`current_date - ${retentionDays}::int`)

  const users = await db.select({ id: auth.id }).from(auth).where(inactive)
  const ids: string[] = []
  for (const { id } of users) {
    await deleteUserFiles(id).then(
      () => ids.push(id),
      () => {},
    )
  }

  if (ids.length) {
    const deleted = await db
      .delete(auth)
      .where(and(inArray(auth.id, ids), inactive))
      .returning({ id: auth.id })
    await log(`Deleted ${deleted.length} users inactive for ${retentionDays} days`, {
      origin: 'clean task',
    })
  }

  const failedWarnings = warningDays > 0 ? await warnInactiveUsers(retentionDays, warningDays) : 0

  const errors = []
  if (users.length > ids.length) {
    errors.push(`files of ${users.length - ids.length} users could not be deleted`)
  }
  if (failedWarnings) errors.push(`${failedWarnings} warnings failed to send`)
  if (errors.length) throw new Error(`Inactive users: ${errors.join(', ')}`)
}

async function warnInactiveUsers(retentionDays: number, warningDays: number) {
  const warnAfterDays = Math.max(retentionDays - warningDays, 0)

  const users = await db
    .select({
      id: auth.id,
      email: auth.email,
      locale: auth.locale,
      lastActiveOn: auth.lastActiveOn,
    })
    .from(auth)
    .where(
      and(
        lt(auth.lastActiveOn, sql`current_date - ${warnAfterDays}::int`),
        isNotNull(auth.email),
        or(isNull(auth.deletionWarnedOn), lte(auth.deletionWarnedOn, auth.lastActiveOn)),
      ),
    )

  let failed = 0
  for (const user of users) {
    // The first nightly run where lastActiveOn < current_date - retentionDays
    const deletionOn = new Date(user.lastActiveOn.getTime() + daysToMilliseconds(retentionDays + 1))
    const locale = user.locale ?? 'en'
    const date = new Intl.DateTimeFormat(locale, { dateStyle: 'long', timeZone: 'UTC' }).format(
      deletionOn,
    )
    try {
      await sendEmailTemplate('inactiveDeletion', { to: user.email!, locale, params: { date } })
      await db
        .update(auth)
        .set({ deletionWarnedOn: sql`current_date` })
        .where(eq(auth.id, user.id))
    } catch {
      failed++
    }
  }

  if (users.length > failed) {
    await log(`Warned ${users.length - failed} inactive users of their deletion`, {
      origin: 'clean task',
    })
  }
  return failed
}

export async function createRefreshToken(userId: string, event: H3Event) {
  const token = generateRefreshToken()
  await updateLastActive(userId)

  await db.insert(refreshTokens).values({
    userId,
    token: hashRefreshToken(token),
  })

  const config = useRuntimeConfig()
  setCookie(event, 'refresh_token', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: config.refreshToken.maxAge,
    path: '/',
  })
  return token
}

export async function verifyRefreshToken(event: H3Event) {
  const existingToken = getCookie(event, 'refresh_token')
  if (!existingToken) {
    throw createError({
      status: 401,
      message: 'No token provided',
    })
  }

  const refreshToken = await db.query.refreshTokens.findFirst({
    where: { token: hashRefreshToken(existingToken) },
  })
  if (!refreshToken) {
    deleteCookie(event, 'refresh_token')
    throw createError({
      status: 401,
      message: 'No token found',
    })
  }

  const user = await db.query.auth.findFirst({
    where: { id: refreshToken.userId },
  })
  if (!user) {
    deleteCookie(event, 'refresh_token')
    throw createError({
      status: 401,
      message: 'No user found',
    })
  }

  if (refreshToken.createdAt <= refreshTokenCutoff()) {
    await cleanRefreshTokens()
    deleteCookie(event, 'refresh_token')
    throw createError({
      status: 401,
      message: 'Token expired',
    })
  }

  return { refreshToken, user }
}

// Takes the token from the cookie, never the stored value
export async function revokeRefreshToken(token: string) {
  liveTokens.delete(hashRefreshToken(token))
  await db.delete(refreshTokens).where(eq(refreshTokens.token, hashRefreshToken(token)))
}

const LIVE_TOKEN_TTL = 60 * 1000
const liveTokens = new Map<string, { user: AuthUser; checkedAt: number }>()

function forgetUserTokens(userId: string) {
  for (const [hash, { user }] of liveTokens) {
    if (user.id === userId) liveTokens.delete(hash)
  }
}

export async function getTokenUser(token: string) {
  const hash = hashRefreshToken(token)
  const cached = liveTokens.get(hash)
  if (cached && Date.now() - cached.checkedAt < LIVE_TOKEN_TTL) return cached.user

  const row = await db.query.refreshTokens.findFirst({
    where: { token: hash },
    with: { auth: true },
  })
  if (!row?.auth || row.createdAt <= refreshTokenCutoff()) {
    liveTokens.delete(hash)
    return null
  }
  if (liveTokens.size > 10000) liveTokens.clear()
  liveTokens.set(hash, { user: row.auth, checkedAt: Date.now() })
  return row.auth
}

function refreshTokenCutoff() {
  return new Date(Date.now() - useRuntimeConfig().refreshToken.maxAge * 1000)
}

export async function cleanRefreshTokens() {
  await db.delete(refreshTokens).where(lte(refreshTokens.createdAt, refreshTokenCutoff()))
}

export async function revokeAllUserTokens(userId: string) {
  forgetUserTokens(userId)
  await db.delete(refreshTokens).where(eq(refreshTokens.userId, userId))
}

export async function revokeOtherUserTokens(event: H3Event, userId: string) {
  const current = getCookie(event, 'refresh_token')
  if (!current) return revokeAllUserTokens(userId)
  forgetUserTokens(userId)
  await db
    .delete(refreshTokens)
    .where(
      and(eq(refreshTokens.userId, userId), ne(refreshTokens.token, hashRefreshToken(current))),
    )
}
