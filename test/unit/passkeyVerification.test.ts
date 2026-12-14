import { describe, it, expect, beforeEach } from 'vitest'
import { resetTestState, setConfig } from '../setup'
import { passkeyUserVerification, requireUserVerification } from '#server-utils/auth'

beforeEach(() => resetTestState())

describe('passkey user verification', () => {
  it('accepts a touch-only security key without forceMfa', () => {
    setConfig({ forceMfa: false })
    expect(passkeyUserVerification()).toBe('preferred')
    expect(() => requireUserVerification(false)).not.toThrow()
    expect(() => requireUserVerification(false, { totp: null })).not.toThrow()
  })

  // signing in with a touch alone would skip the TOTP that the owner enabled
  it('requires a PIN or biometrics when the account has a TOTP', () => {
    setConfig({ forceMfa: false })
    const user = { totp: 'secret' }
    expect(passkeyUserVerification(user)).toBe('required')
    expect(() => requireUserVerification(true, user)).not.toThrow()
    expect(() => requireUserVerification(false, user)).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
  })

  // the passkey is the whole second factor, a touch alone is only one
  it('requires a PIN or biometrics under forceMfa', () => {
    setConfig({ forceMfa: true })
    expect(passkeyUserVerification()).toBe('required')
    expect(() => requireUserVerification(true)).not.toThrow()
    expect(() => requireUserVerification(false)).toThrow(
      expect.objectContaining({ statusCode: 400 }),
    )
  })
})
