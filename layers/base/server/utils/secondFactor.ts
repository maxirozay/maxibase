import type { RequestEvent } from 'nuxt/server'

const NEW_DEVICE_DAYS = 7

export async function reportSecondFactorChange(
  event: RequestEvent,
  change: 'added' | 'removed',
  factor: 'Passkey' | 'TOTP',
) {
  await log(`${factor} ${change}`, { type: 'security', event })

  if (!(await isNewDevice(event, NEW_DEVICE_DAYS))) return
  const user = await requireAuthUser(event)
  if (!user.email) return
  const template = change === 'added' ? 'secondFactorAdded' : 'secondFactorRemoved'
  await sendEmailTemplate(template, {
    to: user.email,
    locale: user.locale ?? 'en',
    params: { factor },
  }).catch((error) => console.error('Second factor email not sent', error))
}
