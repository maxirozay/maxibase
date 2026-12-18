import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { resetTestState, setConfig } from '../setup'
import { authRefreshTokens } from '#server/database/schema'
import {
  createRefreshToken,
  setSession,
  verifyRefreshToken,
  revokeRefreshToken,
  hashRefreshToken,
  cleanRefreshTokens,
  listUserDevices,
  revokeUserDevice,
  rotateRefreshToken,
  getTokenUser,
} from '#server-utils/auth'

// Conditions as plain data, so the in-memory db below can apply them
vi.mock('drizzle-orm', async (importOriginal) => ({
  ...(await importOriginal<typeof import('drizzle-orm')>()),
  and: (...all: unknown[]) => ({ all }),
  eq: (column: unknown, value: unknown) => ({ column, value }),
  lte: (column: unknown, value: unknown) => ({ column, value, lte: true }),
}))

type Row = {
  token: string
  userId: string
  createdAt: Date
  firstSignInAt?: Date | null
  userAgent?: string | null
  ipAddress?: string | null
}
type Condition = { column?: unknown; value?: any; lte?: boolean; all?: Condition[] }

let rows: Row[] = []
const cookies = new Map<string, string>()
const event = {} as any

const matches =
  ({ column, value, lte, all }: Condition) =>
  (row: Row): boolean => {
    if (all) return all.every((condition) => matches(condition)(row))
    if (lte) return column === authRefreshTokens.createdAt && row.createdAt <= value
    if (column === authRefreshTokens.userId) return row.userId === value
    return column === authRefreshTokens.token && row.token === value
  }

const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3600 * 1000)

const addRow = (row: Partial<Row> & { token: string }) =>
  rows.push({ userId: 'user-1', createdAt: hoursAgo(0.5), ...row })

const db = {
  query: {
    authRefreshTokens: {
      findFirst: async ({ where }: { where: { token: string } }) =>
        rows
          .filter((row) => row.token === where.token)
          .map((row) => ({ ...row, user: { id: row.userId } }))[0],
      findMany: async ({ where }: { where: { userId: string; createdAt: { gt: Date } } }) =>
        rows.filter((row) => row.userId === where.userId && row.createdAt > where.createdAt.gt),
    },
    authUsers: { findFirst: async () => ({ id: 'user-1' }) },
  },
  insert: () => ({
    values: async (value: Omit<Row, 'createdAt'>) =>
      void rows.push({ ...value, createdAt: new Date() }),
  }),
  delete: () => ({
    where: (condition: Condition) => {
      const deleted = rows.filter(matches(condition))
      rows = rows.filter((row) => !deleted.includes(row))
      return { returning: async () => deleted }
    },
  }),
  update: (table: unknown) => ({
    set: (values: Partial<Row>) => ({
      where: (condition: Condition) => {
        // updateLastActive is not under test here
        const updated = table === authRefreshTokens ? rows.filter(matches(condition)) : []
        for (const row of updated) Object.assign(row, values)
        return { returning: async () => updated }
      },
    }),
  }),
}

beforeEach(() => {
  resetTestState()
  setConfig({ refreshToken: { maxAge: 3600 } })
  rows = []
  cookies.clear()
  vi.stubGlobal('db', db)
  vi.stubGlobal('getCookie', (_event: unknown, name: string) => cookies.get(name))
  vi.stubGlobal('setCookie', (_event: unknown, name: string, value: string) =>
    cookies.set(name, value),
  )
  vi.stubGlobal('deleteCookie', (_event: unknown, name: string) => cookies.delete(name))
})

afterEach(() => vi.unstubAllGlobals())

describe('refresh tokens', () => {
  it('stores only the hash of a new token', async () => {
    const token = await createRefreshToken('user-1', event)
    expect(cookies.get('refresh_token')).toBe(token)
    expect(rows.map((row) => row.token)).toEqual([hashRefreshToken(token)])
    await expect(verifyRefreshToken(event)).resolves.toMatchObject({ user: { id: 'user-1' } })
  })

  it('rejects a stored hash sent back as the cookie', async () => {
    const token = await createRefreshToken('user-1', event)
    cookies.set('refresh_token', hashRefreshToken(token))
    await expect(verifyRefreshToken(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(cookies.has('refresh_token')).toBe(false)
  })

  it('rejects a token stored in plain text before hashing', async () => {
    const token = 'a'.repeat(43)
    rows.push({ token, userId: 'user-1', createdAt: new Date() })
    cookies.set('refresh_token', token)
    await expect(verifyRefreshToken(event)).rejects.toMatchObject({ statusCode: 401 })
  })

  it('revokes the token from the cookie', async () => {
    const token = await createRefreshToken('user-1', event)
    await revokeRefreshToken(token)
    expect(rows).toEqual([])
  })

  it('rejects an expired token and deletes it', async () => {
    rows.push({ token: hashRefreshToken('old'), userId: 'user-1', createdAt: hoursAgo(2) })
    cookies.set('refresh_token', 'old')
    await expect(verifyRefreshToken(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(rows).toEqual([])
    expect(cookies.has('refresh_token')).toBe(false)
  })

  it('lists the devices of the user and marks the current one', async () => {
    vi.stubGlobal('getRequestHeader', () => 'Firefox')
    await createRefreshToken('user-1', event)
    addRow({ token: 'phone', userAgent: 'Safari' })
    addRow({ token: 'expired', createdAt: hoursAgo(2) })
    addRow({ token: 'other', userId: 'user-2' })
    const devices = await listUserDevices(event, 'user-1')
    expect(devices).toMatchObject([
      {
        userAgent: 'Firefox',
        ipAddress: '203.0.113.1',

        isCurrent: true,
      },
      { id: 'phone', userAgent: 'Safari', isCurrent: false },
    ])
  })

  it('marks the devices on the same network and hides the hash of an IP', async () => {
    addRow({ token: 'same', ipAddress: '203.0.113.1' })
    addRow({ token: 'elsewhere', ipAddress: '198.51.100.7' })
    addRow({ token: 'hashed', ipAddress: '198.51.#a1b2c3d4e5f6' })
    addRow({ token: 'unknown', ipAddress: null })
    const devices = await listUserDevices(event, 'user-1')
    expect(devices.map((device) => device.isSameNetwork)).toEqual([true, false, false, false])
    expect(devices.map((device) => device.ipAddress)).toEqual([
      '203.0.113.1',
      '198.51.100.7',
      '198.51.…',
      null,
    ])
  })

  it('hashes the IP address when storeIp is off', async () => {
    setConfig({ refreshToken: { maxAge: 3600 }, storeIp: true })
    await createRefreshToken('user-1', event)
    expect(rows[0]!.ipAddress).toBe('203.0.113.1')
    setConfig({ refreshToken: { maxAge: 3600 }, storeIp: false })
    await rotateRefreshToken(event)
    expect(rows[0]!.ipAddress).toBe('#hash')
  })

  it('replaces the token of the same device when it is rotated', async () => {
    addRow({ token: hashRefreshToken('old') })
    cookies.set('refresh_token', 'old')
    await rotateRefreshToken(event)
    const token = cookies.get('refresh_token')!
    expect(token).not.toBe('old')
    expect(rows).toMatchObject([{ token: hashRefreshToken(token) }])
    expect(rows[0]!.createdAt.getTime()).toBeGreaterThan(hoursAgo(0.1).getTime())
  })

  it('never changes the first sign-in date of a device', async () => {
    setConfig({ refreshToken: { maxAge: 3600 }, session: {} })
    vi.stubGlobal('replaceUserSession', async (_event: unknown, data: unknown) => data)
    const firstSignInAt = hoursAgo(240)
    addRow({ token: hashRefreshToken('old'), firstSignInAt })
    cookies.set('refresh_token', 'old')
    await rotateRefreshToken(event)
    expect(rows).toMatchObject([{ firstSignInAt }])
    await setSession(event, { id: 'user-1' })
    expect(rows).toMatchObject([{ firstSignInAt }])
    setConfig({ refreshToken: { maxAge: 3600 }, session: { unique: true } })
    await setSession(event, { id: 'user-1' })
    expect(rows).toMatchObject([{ firstSignInAt }])
  })

  it('does not give a user the date of another one on the same device', async () => {
    setConfig({ refreshToken: { maxAge: 3600 }, session: {} })
    vi.stubGlobal('replaceUserSession', async (_event: unknown, data: unknown) => data)
    addRow({ token: hashRefreshToken('old'), firstSignInAt: hoursAgo(240) })
    cookies.set('refresh_token', 'old')
    await setSession(event, { id: 'user-2' })
    expect(rows).toHaveLength(1)
    expect(rows[0]!.firstSignInAt!.getTime()).toBeGreaterThan(hoursAgo(1).getTime())
  })

  it('does not sign a device back in when it is revoked during its rotation', async () => {
    addRow({ token: hashRefreshToken('old') })
    cookies.set('refresh_token', 'old')
    vi.stubGlobal('getRequestHeader', () => void (rows = []))
    await expect(rotateRefreshToken(event)).rejects.toMatchObject({ statusCode: 401 })
    expect(rows).toEqual([])
    expect(cookies.get('refresh_token')).toBe('old')
  })

  it("revokes one device, never another user's", async () => {
    addRow({ token: 'phone' })
    addRow({ token: 'laptop' })
    addRow({ token: 'other', userId: 'user-2' })
    await revokeUserDevice('user-1', 'phone')
    await expect(revokeUserDevice('user-1', 'other')).rejects.toMatchObject({ statusCode: 404 })
    expect(rows.map((row) => row.token)).toEqual(['laptop', 'other'])
  })

  it('stops trusting a revoked device at once', async () => {
    addRow({ token: hashRefreshToken('phone') })
    await expect(getTokenUser('phone')).resolves.toMatchObject({ id: 'user-1' })
    await revokeUserDevice('user-1', hashRefreshToken('phone'))
    await expect(getTokenUser('phone')).resolves.toBeNull()
  })

  // An expired token nobody sends again would otherwise stay in the table forever
  it('cleans only the expired tokens', async () => {
    rows.push(
      { token: 'expired', userId: 'user-1', createdAt: hoursAgo(2) },
      { token: 'valid', userId: 'user-1', createdAt: hoursAgo(0.5) },
    )
    await cleanRefreshTokens()
    expect(rows.map((row) => row.token)).toEqual(['valid'])
  })
})
