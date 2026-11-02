import { randomBytes } from 'crypto'
import type { RequestEvent } from 'nuxt/server'
import type { OTP } from '../api/auth/otp/get.post'

// The provider must have verified the email: it decides which account is signed in
export async function signInWithSSO(event: RequestEvent, email: string) {
  let user = await findAuthUserByEmail(email, { withCredentials: true })
  if (!user) {
    if (!useRuntimeConfig().autoSignup) throw createError({ status: 404, message: 'User not found' })
    user = await createAuthUser(event, { email })
  }

  const factor = getSecondFactor(user)
  if (factor) return redirectToSecondFactor(event, user.email!, factor)

  await setSession(event, user)
  return sendRedirect(event, '/')
}

async function redirectToSecondFactor(event: RequestEvent, email: string, factor: 'TOTP' | 'Passkey') {
  // Not in the URL, so a crafted link cannot sign someone in to another account
  setCookie(event, 'sso_email', email, {
    secure: true,
    sameSite: 'lax',
    maxAge: 60,
    path: '/',
  })
  // A passkey signs in on its own, only the TOTP needs proof of this first factor
  if (factor === 'Passkey') return sendRedirect(event, '/signin')

  const token = randomBytes(32).toString('base64url')
  await useKV('auth').setItem<OTP>(email, {
    token: await hashPassword(token),
    attempts: 0,
    sentAt: Date.now(),
  })
  return sendRedirect(event, `/signin?token=${token}`)
}
