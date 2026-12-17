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
