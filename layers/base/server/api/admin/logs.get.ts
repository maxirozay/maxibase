import { defineEventHandler, getValidatedQuery } from 'nuxt/server'
import z from 'zod'
import { EmptyFilter } from 'drizzle-orm/relations'

const querySchema = z.object({
  from: z.iso.datetime(),
  to: z.iso.datetime(),
  search: z.string().optional(),
  type: z.enum(logTypeValues).optional().catch(undefined),
  source: z.enum(['client', 'server']).optional().catch(undefined),
  limit: z.coerce.number().int().positive().max(2000).default(200),
})

export default defineEventHandler(async (event) => {
  const { from, to, search, type, source, limit } = await getValidatedQuery(
    event,
    querySchema.parse,
  )
  const text = prepareStringForSearch(search)

  const rows = await db.query.authLogs.findMany({
    where: {
      time: {
        gte: new Date(from),
        lte: new Date(to),
      },
      type: type ? { eq: type } : EmptyFilter,
      // /api/log adds the client prefix to what the browsers send
      origin: source ? { [source === 'client' ? 'like' : 'notLike']: 'client%' } : EmptyFilter,
      OR: text
        ? [
            { summary: { ilike: text } },
            { origin: { ilike: text } },
            { user: { email: { ilike: text } } },
          ]
        : EmptyFilter,
    },
    orderBy: {
      time: 'desc',
    },
    limit: limit + 1,
    with: {
      user: {
        columns: {
          email: true,
        },
      },
    },
  })

  return {
    logs: rows.slice(0, limit),
    hasMore: rows.length > limit,
    limit,
  }
})
