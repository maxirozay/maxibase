import { defineEventHandler, getValidatedQuery } from 'nuxt/server'
import z from 'zod'

const querySchema = z.object({ from: z.iso.datetime() })

// Whether to tell this admin that the server logged errors
export default defineEventHandler(async (event) => {
  const { from } = await getValidatedQuery(event, querySchema.parse)
  const { user } = await requireUserSession(event)
  if (!getsLogAlerts(user.email)) return { hasErrors: false }

  const error = await db.query.authLogs.findFirst({
    columns: { id: true },
    where: {
      type: 'error',
      time: { gte: new Date(from) },
      // /api/log adds the client prefix to what the browsers send
      origin: { notLike: 'client%' },
    },
  })
  return { hasErrors: !!error }
})
