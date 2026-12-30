// https://nuxt.com/docs/api/configuration/nuxt-config
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const authTypes = { path: fileURLToPath(new URL('./shared/types/auth.d.ts', import.meta.url)) }

/** @type {import('nuxt/schema').NuxtConfig} */
export default {
  routeRules: {
    '/images/auth/**': { headers: { 'cache-control': 'public, max-age=31536000, immutable' } },
  },
  runtimeConfig: {
    public: {
      anonymousSignup: false,
      legal: {
        termsUrl: '',
        privacyUrl: '',
      },
      password: {
        min: 16,
        max: 64,
      },
      refreshToken: {
        rotateAfter: 60 * 60 * 24, // 1 day
      },
      recentAuth: {
        maxAge: 300, // 5 minutes
      },
      oauth: {
        microsoft: false,
      },
      files: {
        url: '/files',
        chunkSize: 5, // in MB
        maxSize: 100, // in MB
        presign: true,
      },
    },
    session: {
      maxAge: 3600, // 1 hour
      unique: false,
    },
    oauth: {
      microsoft: {
        clientId: '',
        clientSecret: '',
        tenant: 'organizations',
      },
    },
    refreshToken: {
      maxAge: 60 * 60 * 24 * 30, // 30 days
    },
    otp: {
      maxAge: 60 * 15, // 15 minutes
    },
    autoSignup: false,
    forceMfa: false,
    db: '',
    smtp: {
      host: '',
      port: 465,
      user: '',
      pass: '',
      from: '',
    },
    filesPublicFolder: 'files/public',
    filesPrivateFolder: 'files/private',
    filesQuota: 0, // MB per u/{id} and o/{id} folder, public and private together, 0 = no limit
    filesCopy: {
      maxFiles: 1000, // per copy, a move is not limited
      maxSize: 1000, // in MB per copy
    },
    s3: {
      redirect: true,
      endpoint: '',
      region: 'us-east-1',
      publicBucket: '',
      privateBucket: '',
      accessKeyId: '',
      secretAccessKey: '',
    },
    backup: {
      dumpArgs: '-F c --exclude-table-data=auth.refresh_tokens',
      retentionDays: 30,
      agePublicKey: '', // age public key to encrypt backups
    },
    storeIp: true, // false keeps only the start and a hash of IPs, except in the logs of admins
    logs: {
      retentionDays: 90,
      alertEmails: '', // comma-separated, the only admins told about errors, empty for all of them
    },
    inactiveUsers: {
      retentionDays: 0, // delete users inactive for this many days, 0 keeps them forever
      warningDays: 30, // email users this many days before deletion, 0 deletes without warning
    },
    rateLimit: {
      enabled: true,
      banMultiplier: 5, // banned after limit × multiplier requests in one window
      banSeconds: 3600,
      // Number of reverse proxies in front of the app. Set to 0 when directly exposed, else
      // clients can spoof x-forwarded-for and bypass every limit below.
      trustedProxies: 1,
      otpEmailsPerHour: 500, // OTP emails sent in total, from every client; 0 for no cap
      // wrong passwords and codes from one client, which is then refused until the window ends
      failedAuth: { limit: 20, window: 3600 },
    },
  },
  csp: {
    // Only scripts are restricted: the policy is set at build time, when the origins of the S3
    // buckets and of the public files are not known
    directives: {
      'default-src': false,
      'style-src': false,
      'style-src-attr': false,
      'img-src': false,
      'font-src': false,
      'frame-ancestors': false,
      'base-uri': ["'self'"],
    },
  },
  nitro: {
    experimental: {
      tasks: true,
    },
    scheduledTasks: {
      '0 3 * * *': 'backup',
      '0 2 * * *': 'clean',
    },
    kv: {
      auth: {
        driver: 'lru-cache',
        max: 100_000,
        ttl: 15 * 60 * 1000,
      },
    },
    serverAssets: [
      { baseName: 'base', dir: fileURLToPath(new URL('../../server/assets', import.meta.url)) },
    ],
  },
  i18n: {
    locales: [
      { code: 'en', language: 'en', file: 'en.json' },
      { code: 'fr', language: 'fr', file: 'fr.json' },
    ],
    defaultLocale: 'en',
    strategy: 'prefix_except_default',
  },
  auth: {
    webAuthn: true,
  },
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: [
    '@nuxt/hints',
    '@nuxt/icon',
    'nuxt-auth-utils',
    '@pinia/nuxt',
    '@nuxtjs/i18n',
    (_, nuxt) => {
      // @nuxtjs/i18n doesn't apply route rules to the locale-prefixed routes: /fr/admin/**
      // would lose the ssr, headers and appMiddleware of /admin/**. Copy each rule to them.
      nuxt.hook('nitro:config', (nitroConfig) => {
        const { strategy, locales = [] } = nuxt.options.i18n ?? {}
        if (strategy === 'no_prefix') return
        const rules = (nitroConfig.routeRules ??= {})
        // a redirect target is in one language, so it is not copied
        for (const [path, { redirect: _, ...rule }] of Object.entries(rules)) {
          if (path.startsWith('/api/')) continue
          for (const locale of locales) {
            const localized = `/${locale.code ?? locale}${path === '/' ? '' : path}`
            // a rule written for the prefixed path wins over the copy
            rules[localized] = { ...rule, ...rules[localized] }
          }
        }
      })
    },
    (_, nuxt) => {
      // #database/{name} is the project's server/database/{name}.ts, else the layer's default
      for (const name of ['db', 'relations', 'access']) {
        const own = `${nuxt.options.serverDir}/database/${name}`
        nuxt.options.alias[`#database/${name}`] = existsSync(`${own}.ts`)
          ? own
          : fileURLToPath(new URL(`./server/database/defaults/${name}`, import.meta.url))
      }
    },
  ],
  pinia: {
    storesDirs: ['stores'],
  },
  vite: {
    optimizeDeps: {
      include: ['qrcode'],
    },
    environments: {
      // in dev the server imports dependencies from node_modules: the `module` entry of
      // @aws-sdk/* is ESM without file extensions, which Node can't load
      nitro: { resolve: { mainFields: ['main'] } },
    },
  },
  hooks: {
    'prepare:types': ({ references, sharedReferences, nodeReferences }) => {
      references.push(authTypes)
      sharedReferences.push(authTypes)
      nodeReferences.push(authTypes)
    },
    'nitro:prepare:types': ({ references }) => {
      references.push(authTypes)
    },
  },
}
