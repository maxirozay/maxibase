import { defineEventHandler, readValidatedBody } from 'nuxt/server'
import { z } from 'zod'

const bodySchema = z.object({
  id: z.string().min(1),
})

export default defineEventHandler(async (event) => {
  const { id } = await readValidatedBody(event, bodySchema.parse)
  const { user } = await requireRecentAuth(event)
  await revokeUserDevice(user.id, id)
})
