import { vi } from 'vitest'
import { emailSchema, otpSchema } from '#server-utils/schemas'

// The layer's own utils are auto-imports, plain globals at runtime, and test/stubs/server.ts
// forwards nuxt/server and nitro/* here too. These stubs stand in for them so the units
// under test can be imported directly, without booting a Nuxt server or a database.

type AnyRecord = Record<string, any>

const defaultConfig = () => ({
  public: {
    url: 'https://app.test',
    name: 'Test app',
    files: { url: '/files', chunkSize: 5, maxSize: 10 },
    password: { min: 16, max: 64 },
  },
  filesPublicFolder: 'files/public',
  filesPrivateFolder: 'files/private',
  filesCopy: { maxFiles: 1000, maxSize: 1000 },
  filesQuota: 0,
  s3: { endpoint: '', accessKeyId: '' },
  rateLimit: {
    enabled: true,
    banMultiplier: 5,
    banSeconds: 3600,
    otpEmailsPerHour: 500,
    failedAuth: { limit: 20, window: 3600 },
  },
  otp: { maxAge: 900 },
  storeIp: true,
  logs: { retentionDays: 90, alertEmails: '' },
  inactiveUsers: { retentionDays: 0, warningDays: 30 },
})

export let config: AnyRecord = defaultConfig()

export function setConfig(overrides: AnyRecord = {}) {
  config = { ...defaultConfig(), ...overrides }
  return config
}

export const storage = new Map<string, any>()

export const session: { user?: AnyRecord } = {}

export const logSpy = vi.fn(async () => {})

export function resetTestState() {
  config = defaultConfig()
  storage.clear()
  delete session.user
  logSpy.mockClear()
}

class HttpError extends Error {
  statusCode: number
  status: number
  statusMessage?: string
  constructor(input: AnyRecord) {
    super(input.message ?? 'Error')
    this.statusCode = input.status ?? input.statusCode ?? 500
    this.status = this.statusCode
    this.statusMessage = input.statusText ?? input.statusMessage
  }
}

Object.assign(globalThis, {
  // Real schemas, not stubs: handlers validate against them.
  emailSchema,
  otpSchema,
  useRuntimeConfig: () => config,
  createError: (input: AnyRecord) => new HttpError(input),
  defineEventHandler: (handler: any) => handler,
  getUserSession: async () => session,
  requireUserSession: async () => {
    if (!session.user) throw new HttpError({ status: 401, message: 'Not authenticated' })
    return session
  },
  getClientIP: (event: AnyRecord) => event?.ip ?? '203.0.113.1',
  getStoredIP: async (event: AnyRecord) =>
    config.storeIp ? (event?.ip ?? '203.0.113.1') : '#hash',
  rateLimitIP: (ip: string) => ip,
  log: logSpy,
  useKV: (base: string) => ({
    getItem: async (key: string) => structuredClone(storage.get(`${base}:${key}`) ?? null),
    setItem: async (key: string, value: unknown) =>
      void storage.set(`${base}:${key}`, structuredClone(value)),
    removeItem: async (key: string) => void storage.delete(`${base}:${key}`),
  }),
  // Stand-in for scrypt: same shape (opaque string in, boolean out), no cost.
  hashPassword: async (value: string) => `hashed:${value}`,
  verifyPassword: async (hash: string, value: string) => hash === `hashed:${value}`,
  readValidatedBody: async (event: AnyRecord, parse: (body: unknown) => unknown) =>
    parse(event?.body),
  getCookie: (event: AnyRecord, name: string) => event?.cookies?.[name],
  setCookie: (event: AnyRecord, name: string, value: string) => {
    if (event) event.cookies = { ...event.cookies, [name]: value }
  },
  deleteCookie: (event: AnyRecord, name: string) => {
    if (event?.cookies) delete event.cookies[name]
  },
  setResponseStatus: vi.fn(),
  getRequestHeader: vi.fn(),
  sendRedirect: vi.fn(),
  // Real per-account limits would carry over between tests; rateLimit.test covers them
  enforceAccountLimit: vi.fn(async () => {}),
  enforceOTPEmailCap: vi.fn(async () => {}),
  checkFailedAuth: vi.fn(),
  recordFailedAuth: vi.fn(async () => {}),
  definePlugin: (plugin: unknown) => plugin,
  defineTask: (task: unknown) => task,
})
