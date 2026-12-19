import { createError } from 'nuxt/server'
import { useKV } from 'nitro/kv'
import type { RequestEvent } from 'nuxt/server'

export const webAuthnChallengeStore = {
  async storeChallenge(_event: RequestEvent, challenge: string, attemptId: string) {
    await useKV('auth').setItem(`attempt:${attemptId}`, challenge)
  },
  async getChallenge(_event: RequestEvent, attemptId: string) {
    const challenge = await useKV('auth').getItem<string>(`attempt:${attemptId}`)
    await useKV('auth').removeItem(`attempt:${attemptId}`)
    if (!challenge) throw createError({ status: 400, message: 'Challenge expired' })
    return challenge
  },
}

const PROVIDERS_URL =
  'https://raw.githubusercontent.com/passkeydeveloper/passkey-authenticator-aaguids/main/aaguid.json'

async function getPasskeyProvider(aaguid: string) {
  try {
    const response = await fetch(PROVIDERS_URL, { signal: AbortSignal.timeout(3000) })
    const providers = (await response.json()) as Record<string, { name: string }>
    return providers[aaguid]?.name.slice(0, 50)
  } catch {}
}

export async function getPasskeyName(aaguid: string) {
  const date = new Date().toISOString().substring(0, 10)
  const provider = await getPasskeyProvider(aaguid)
  return provider ? `${provider} ${date}` : date
}
