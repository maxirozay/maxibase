import { createError, defineEventHandler, readValidatedBody, useRuntimeConfig } from 'nuxt/server'
import { useKV } from 'nitro/kv'
import { z } from 'zod'
import crypto from 'crypto'

const bodySchema = z.object({
  email: emailSchema,
  locale: z.string().optional(),
  goto: z.string().optional(),
  path: z.string().optional(),
})

export interface OTP {
  otp?: string // absent after an SSO sign-in, which only issues a token
  token?: string // absent on flows that issue no link
  attempts: number
  sentAt: number
}

export default defineEventHandler(async (event) => {
  const {
    email,
    locale = 'en',
    goto,
    path = 'signin',
  } = await readValidatedBody(event, bodySchema.parse)

  await enforceAccountLimit(event, 'otpSend', email)

  const storage = useKV('auth')
  const record = await storage.getItem<OTP>(email)
  if (record && Date.now() < record.sentAt! + 60000) {
    throw createError({ status: 400, message: 'Wait a minute before requesting a new OTP.' })
  }
  await enforceOTPEmailCap(event)

  const pathname = path.split(/[?#]/)[0]!
  const magicLinkPath = safePath(pathname.startsWith('/') ? pathname : `/${pathname}`, '/signin')
  const linkGoto = goto ? safePath(goto, '') : ''

  const otp = generateOTP()
  const token = crypto.randomBytes(32).toString('base64url')
  await storage.setItem(email, {
    otp: await hashPassword(otp),
    attempts: 0,
    sentAt: Date.now(),
    token: await hashPassword(token),
  })

  try {
    await sendEmailTemplate('otp', {
      to: email,
      locale,
      params: {
        otp,
        validity: Math.round(useRuntimeConfig().otp.maxAge / 60),
        magicLink: getMagicLink(magicLinkPath, token, linkGoto),
      },
    })
  } catch (error) {
    await storage.removeItem(email)
    throw createError({
      status: 502,
      message: 'Could not send the email. Please try again.',
      cause: error,
    })
  }
})

function getMagicLink(path: string, token: string, goto: string) {
  const url = new URL(`${useRuntimeConfig().public.url.replace(/\/+$/, '')}${path}`)
  url.searchParams.set('token', token)
  if (goto) url.searchParams.set('goto', goto)
  return url.toString()
}

export function generateOTP(length = 6): string {
  const otp = crypto.randomInt(Math.pow(10, length - 1), Math.pow(10, length))
  return otp.toString()
}
