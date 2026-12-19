import {
  createError,
  deleteCookie,
  getCookie,
  getRequestHeader,
  setCookie,
  useRuntimeConfig,
} from 'nuxt/server'
import { authUsers, authLogs, authRefreshTokens } from '#server/database/schema'
import { and, eq, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm'
import { createHash, randomBytes } from 'crypto'
import type { RequestEvent } from 'nuxt/server'

type AuthUser = typeof authUsers.$inferSelect
type SessionUser = Pick<AuthUser, 'id'> & Partial<Pick<AuthUser, 'email' | 'role' | 'locale'>>

export async function mfaSetupFlag(user: SessionUser) {
  const config = useRuntimeConfig()
  if (!config.forceMfa || !user.email) return

  const row = await db.query.authUsers.findFirst({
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

// Without an email, the user is anonymous
export async function createAuthUser(event: RequestEvent, { email }: { email?: string } = {}) {
  const insertedUsers = await db
    .insert(authUsers)
    .values({
      email: email?.trim().toLowerCase(),
      locale: getRequestLocale(event),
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

export async function setAuthUserEmail(id: string, email: string) {
  const updatedUsers = await db
    .update(authUsers)
    .set({
      email: email.trim().toLowerCase(),
    })
    .where(and(eq(authUsers.id, id), isNull(authUsers.email)))
    .returning()
  if (!updatedUsers[0]) {
    throw createError({
      status: 409,
      message: 'This account already has an email.',
    })
  }
  await revokeAllUserTokens(id)
  return updatedUsers[0]
}

type UserQueryOptions = { withCredentials?: boolean }

export async function requireAuthUser(
  event: RequestEvent,
  { withCredentials = false }: UserQueryOptions = {},
) {
  const id = (await getUserSession(event)).user?.id
  if (!id) {
    throw createError({
      status: 401,
      message: 'Not authenticated',
    })
  }

  const user = await db.query.authUsers.findFirst({
    where: { id },
    with: { credentials: withCredentials },
  })
  if (!user) {
    throw createError({
      status: 404,
      message: 'User not found',
    })
  }
  return user
}

export function findAuthUserByEmail(
  email: string,
  { withCredentials = false }: UserQueryOptions = {},
) {
  return db.query.authUsers.findFirst({
    where: { email: email.trim().toLowerCase() },
    with: { credentials: withCredentials },
  })
}

// refresh: false keeps the refresh token and authenticatedAt, to update the session data only
export async function setSession(event: RequestEvent, user: SessionUser, { refresh = true } = {}) {
  if (refresh) {
    const existingToken = getCookie(event, 'refresh_token')
    const replaced = existingToken ? await revokeRefreshToken(existingToken) : undefined
    if (useRuntimeConfig().session.unique) await revokeAllUserTokens(user.id)

    // Signing in again on the same device keeps its date
    const firstSignInAt = replaced?.userId === user.id ? replaced.firstSignInAt : null
    await createRefreshToken(user.id, event, firstSignInAt)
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

async function logAdminSignIn(event: RequestEvent, user: SessionUser) {
  const ip = getClientIP(event)
  const [known] = await db
    .select({ id: authLogs.id })
    .from(authLogs)
    .where(
      and(
        eq(authLogs.userId, user.id),
        eq(authLogs.summary, 'Admin signed in'),
        eq(authLogs.ipAddress, ip),
      ),
    )
    .limit(1)
  await log('Admin signed in', { type: 'security', event })

  if (known || !user.email) return
  const userAgent = getRequestHeader(event, 'user-agent') ?? '-'
  const { retentionDays } = useRuntimeConfig().logs
  sendEmailTemplate('newSignIn', {
    to: user.email,
    locale: user.locale ?? 'en',
    params: { ip, userAgent, retentionDays },
  }).catch((error) => console.error('New sign-in email not sent', error))
}

export async function requireRecentAuth(event: RequestEvent) {
  const session = await requireUserSession(event)

  if (session.user.isAnonymous) {
    const [user] = await db
      .select({ email: authUsers.email })
      .from(authUsers)
      .where(eq(authUsers.id, session.user.id))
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
    .update(authUsers)
    .set({ lastActiveOn: sql`current_date` })
    .where(and(eq(authUsers.id, userId), lt(authUsers.lastActiveOn, sql`current_date`)))
}

export async function cleanInactiveUsers() {
  const { retentionDays, warningDays } = useRuntimeConfig().inactiveUsers
  if (!Number.isInteger(retentionDays) || retentionDays <= 0) {
    throw new Error(`Inactive users: invalid retentionDays ${JSON.stringify(retentionDays)}`)
  }
  const inactive = lt(authUsers.lastActiveOn, sql`current_date - ${retentionDays}::int`)

  const users = await db.select({ id: authUsers.id }).from(authUsers).where(inactive)
  const ids: string[] = []
  for (const { id } of users) {
    await deleteUserFiles(id).then(
      () => ids.push(id),
      () => {},
    )
  }

  if (ids.length) {
    const deleted = await db
      .delete(authUsers)
      .where(and(inArray(authUsers.id, ids), inactive))
      .returning({ id: authUsers.id })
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
      id: authUsers.id,
      email: authUsers.email,
      locale: authUsers.locale,
      lastActiveOn: authUsers.lastActiveOn,
    })
    .from(authUsers)
    .where(
      and(
        lt(authUsers.lastActiveOn, sql`current_date - ${warnAfterDays}::int`),
        isNotNull(authUsers.email),
        or(
          isNull(authUsers.deletionWarnedOn),
          lte(authUsers.deletionWarnedOn, authUsers.lastActiveOn),
        ),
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
        .update(authUsers)
        .set({ deletionWarnedOn: sql`current_date` })
        .where(eq(authUsers.id, user.id))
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

async function getDevice(event: RequestEvent) {
  return {
    userAgent: getRequestHeader(event, 'user-agent') ?? null,
    ipAddress: await getStoredIP(event),
  }
}

function setRefreshTokenCookie(event: RequestEvent, token: string) {
  setCookie(event, 'refresh_token', token, {
    httpOnly: true,
    secure: true,
    sameSite: 'strict',
    maxAge: useRuntimeConfig().refreshToken.maxAge,
    path: '/',
  })
}

export async function createRefreshToken(
  userId: string,
  event: RequestEvent,
  firstSignInAt?: Date | null,
) {
  const token = generateRefreshToken()
  await updateLastActive(userId)

  await db.insert(authRefreshTokens).values({
    userId,
    token: hashRefreshToken(token),
    firstSignInAt: firstSignInAt ?? new Date(),
    ...(await getDevice(event)),
  })

  setRefreshTokenCookie(event, token)
  return token
}

export async function rotateRefreshToken(event: RequestEvent) {
  const { refreshToken, user } = await verifyRefreshToken(event)
  const token = generateRefreshToken()
  await updateLastActive(user.id)

  const rotated = await db
    .update(authRefreshTokens)
    .set({ token: hashRefreshToken(token), createdAt: new Date(), ...(await getDevice(event)) })
    .where(eq(authRefreshTokens.token, refreshToken.token))
    .returning({ userId: authRefreshTokens.userId })
  liveTokens.delete(refreshToken.token)
  if (!rotated.length) {
    throw createError({
      status: 401,
      message: 'No token found',
    })
  }

  setRefreshTokenCookie(event, token)
}

export async function verifyRefreshToken(event: RequestEvent) {
  const existingToken = getCookie(event, 'refresh_token')
  if (!existingToken) {
    throw createError({
      status: 401,
      message: 'No token provided',
    })
  }

  const refreshToken = await db.query.authRefreshTokens.findFirst({
    where: { token: hashRefreshToken(existingToken) },
  })
  if (!refreshToken) {
    deleteCookie(event, 'refresh_token')
    throw createError({
      status: 401,
      message: 'No token found',
    })
  }

  const user = await db.query.authUsers.findFirst({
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
  const [revoked] = await db
    .delete(authRefreshTokens)
    .where(eq(authRefreshTokens.token, hashRefreshToken(token)))
    .returning()
  return revoked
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

  const row = await db.query.authRefreshTokens.findFirst({
    where: { token: hash },
    with: { user: true },
  })
  if (!row?.user || row.createdAt <= refreshTokenCutoff()) {
    liveTokens.delete(hash)
    return null
  }
  if (liveTokens.size > 10000) liveTokens.clear()
  liveTokens.set(hash, { user: row.user, checkedAt: Date.now() })
  return row.user
}

function refreshTokenCutoff() {
  return new Date(Date.now() - useRuntimeConfig().refreshToken.maxAge * 1000)
}

export async function cleanRefreshTokens() {
  await db.delete(authRefreshTokens).where(lte(authRefreshTokens.createdAt, refreshTokenCutoff()))
}

// The id is the stored hash, which can't be used as a refresh token
export async function listUserDevices(event: RequestEvent, userId: string) {
  const current = getCookie(event, 'refresh_token')
  const currentHash = current && hashRefreshToken(current)
  const currentNetwork = rateLimitIP(await getStoredIP(event))
  const tokens = await db.query.authRefreshTokens.findMany({
    where: { userId, createdAt: { gt: refreshTokenCutoff() } },
    orderBy: { createdAt: 'desc' },
  })
  return tokens.map(({ token, userAgent, ipAddress, firstSignInAt, createdAt }) => ({
    id: token,
    userAgent,
    ipAddress: ipAddress && ipAddress.replace(/#.*/, '…'), // users don't need the hash
    isSameNetwork: !!ipAddress && rateLimitIP(ipAddress) === currentNetwork,
    firstSignInAt,
    lastActiveAt: createdAt, // reset when the token is rotated
    isCurrent: token === currentHash,
  }))
}

// A device without a known sign-in date counts as new
export async function isNewDevice(event: RequestEvent, days: number) {
  const token = getCookie(event, 'refresh_token')
  const device =
    token &&
    (await db.query.authRefreshTokens.findFirst({ where: { token: hashRefreshToken(token) } }))
  if (!device || !device.firstSignInAt) return true
  return Date.now() - device.firstSignInAt.getTime() < daysToMilliseconds(days)
}

export async function revokeUserDevice(userId: string, id: string) {
  const [revoked] = await db
    .delete(authRefreshTokens)
    .where(and(eq(authRefreshTokens.token, id), eq(authRefreshTokens.userId, userId)))
    .returning({ userId: authRefreshTokens.userId })
  if (!revoked) {
    throw createError({
      status: 404,
      message: 'Device not found',
    })
  }
  liveTokens.delete(id)
}

export async function revokeAllUserTokens(userId: string) {
  forgetUserTokens(userId)
  await db.delete(authRefreshTokens).where(eq(authRefreshTokens.userId, userId))
}

export async function revokeOtherUserTokens(event: RequestEvent, userId: string) {
  const current = getCookie(event, 'refresh_token')
  if (!current) return revokeAllUserTokens(userId)
  forgetUserTokens(userId)
  await db
    .delete(authRefreshTokens)
    .where(
      and(
        eq(authRefreshTokens.userId, userId),
        ne(authRefreshTokens.token, hashRefreshToken(current)),
      ),
    )
}
