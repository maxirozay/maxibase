import { defineEventHandler, readValidatedBody, useRuntimeConfig } from 'nuxt/server'
import { z } from 'zod'

const bodySchema = z.object({
  files: z
    .array(
      z.object({
        name: z.string().min(1),
        type: z.string().optional(),
        size: z.number().int().nonnegative(),
      }),
    )
    .min(1),
  path: z.string().optional(),
  isPrivate: z.boolean().optional(),
  maxAge: z.number().int().nonnegative().optional(),
})

export default defineEventHandler(async (event) => {
  await requireUserSession(event)
  requireBodySize(event, 1024 * 1024)
  const { files, ...options } = await readValidatedBody(event, bodySchema.parse)
  if (!useRuntimeConfig().public.files.presign || !useS3()) return null
  return Promise.all(files.map((file) => getPresignedUpload(event, file, options)))
})
