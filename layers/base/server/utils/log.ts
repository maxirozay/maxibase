import { useRuntimeConfig } from 'nuxt/server'
import { authLogs, authUsers } from '#server/database/schema'
import { and, desc, eq, gte, isNotNull, lt, sql } from 'drizzle-orm'
import type { RequestEvent } from 'nuxt/server'

const MAX_DAILY_DUPLICATES = 100

export type LogOptions = {
  data?: unknown
  origin?: string // defaults to the event's path and method, or to server
  type?: string
  event?: RequestEvent // adds the user, IP address and user agent
}

export async function log(
  summary: string,
  { data, origin, type = 'info', event }: LogOptions = {},
) {
  const session = event ? await getUserSession(event) : null
  // The IP of admins is kept even without storeIp
  const getIP = session?.user?.role === 'admin' ? getClientIP : getStoredIP

  const row = {
    userId: session?.user?.id,
    type,
    origin: origin || (event ? `${event.url.pathname} ${event.req.method}` : 'server'),
    summary,
    data,
    ipAddress: event ? await getIP(event) : null,
    userAgent: event?.req.headers.get('user-agent'),
  }

  // Security logs are an audit trail, each keeps its own user and IP address
  const today = type === 'security' ? [] : await findTodaysDuplicates(row)
  if (today.length < MAX_DAILY_DUPLICATES) {
    await db.insert(authLogs).values(row)
    if (today.length === MAX_DAILY_DUPLICATES - 1) {
      alertAdmins(row).catch((error) => console.error('Log alert not sent', error))
    }
    return
  }

  // The row describes the latest occurrence, undefined would keep the previous value
  await db
    .update(authLogs)
    .set({
      userId: row.userId ?? null,
      data: row.data ?? null,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent ?? null,
      time: new Date(),
      count: sql`${authLogs.count} + 1`,
    })
    .where(eq(authLogs.id, today[0]!.id))
}

type LogRow = { summary: string; origin: string; type: string }

function findTodaysDuplicates({ summary, origin, type }: LogRow) {
  const startOfDay = new Date()
  startOfDay.setUTCHours(0, 0, 0, 0)

  return db
    .select({ id: authLogs.id })
    .from(authLogs)
    .where(
      and(
        eq(authLogs.summary, summary),
        eq(authLogs.origin, origin),
        eq(authLogs.type, type),
        gte(authLogs.time, startOfDay),
      ),
    )
    .orderBy(desc(authLogs.time))
    .limit(MAX_DAILY_DUPLICATES)
}

export function getsLogAlerts(email?: string | null) {
  const emails = useRuntimeConfig()
    .logs.alertEmails.split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
  return !emails.length || (!!email && emails.includes(email.toLowerCase()))
}

async function alertAdmins({ summary, origin, type }: LogRow) {
  const admins = await db
    .select({ email: authUsers.email, locale: authUsers.locale })
    .from(authUsers)
    .where(and(eq(authUsers.role, 'admin'), isNotNull(authUsers.email)))

  const logsUrl = `${useRuntimeConfig().public.url.replace(/\/+$/, '')}/admin/logs`
  await Promise.all(
    admins
      .filter((admin) => getsLogAlerts(admin.email))
      .map((admin) =>
        sendEmailTemplate('logAlert', {
          to: admin.email!,
          locale: admin.locale ?? 'en',
          params: { summary, origin, type, count: MAX_DAILY_DUPLICATES, logsUrl },
        }),
      ),
  )
}

export async function cleanLogs() {
  const config = useRuntimeConfig()
  const retentionMS = daysToMilliseconds(config.logs.retentionDays)
  const cutoffDate = new Date(Date.now() - retentionMS)

  await db.delete(authLogs).where(lt(authLogs.time, cutoffDate))
}
