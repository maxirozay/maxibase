# Migrating to v2

v2 moves the layer to Nuxt 5 and groups every breaking change in one release.

The existing SQL table and column names stay the same. The only database changes are three new
columns on `auth.refresh_tokens` (`first_sign_in_at`, `user_agent` and `ip_address`), and a `count`
column and an index on `auth.logs`: run `pnpm db:generate` and migrate before deploying. If your
schema has its own copy of `authRefreshTokens` or `authLogs`, add them to it:

```ts
// authRefreshTokens
firstSignInAt: timestamp({ withTimezone: true }),
userAgent: text(),
ipAddress: text(),

// authLogs
count: integer().notNull().default(1),
// and with its indexes
index('logs_summary_idx').using('hash', table.summary),
```

## Nuxt 5

Add `vue` and `vue-router` to your `dependencies`. Nitro v3 bundles every dependency into the
server and no longer finds them through Nuxt's.

`nuxt` (`^5.0.0-alpha.1`), `drizzle-orm` (`^1.0.0-rc.6`), `nitro`, `lru-cache` (`^11.2.6`), `vue` and
`vue-router` are now peer dependencies of the layer: it uses your copies instead of shipping its
own, so keep all six in your `package.json`. Install the `nitro` version your Nuxt release expects.
Nitro loads `lru-cache` from your project for the layer's `auth` storage, `nuxt prepare` fails
without it.

Sessions are sealed with `NUXT_APP_SECRET`, `NUXT_SESSION_PASSWORD` is no longer read. Set it in
every env file (`openssl rand -base64 32`). The session cookies of v1 can't be opened anymore, but a
signed-in user still has a refresh token, so the next request signs them back in without them
noticing. Only their next sensitive action asks to confirm their identity again.

In `package.json`, `db:migrate` runs the script with node:

```json
"db:migrate": "node node_modules/maxibase/scripts/db/migrate.mjs"
```

Nitro reserves dotted suffixes in server file names: a middleware like `server/middleware/4.org.ts`
fails the build. Rename it `4-org.ts`. The layer's middlewares are now `0-rate-limit.ts`,
`1-session.ts`, `2-mfa.ts` and `3-admin.ts`, and still run in that order.

### Your server code

Nuxt 5 no longer auto-imports the Nitro and h3 utilities in server code. Import them from
`nuxt/server`, or enable `experimental.nitroAutoImports` while you migrate. The layer's own utils
(`db`, `log`, `requireAdmin`…) and those of nuxt-auth-utils are still auto-imported.

```ts
import { createError, defineEventHandler, readValidatedBody, useRuntimeConfig } from 'nuxt/server'
```

| v1                                           | v2                                                |
| -------------------------------------------- | ------------------------------------------------- |
| `import type { H3Event } from 'h3'`          | `import type { RequestEvent } from 'nuxt/server'` |
| `useStorage('auth')`                         | `useKV('auth')` from `nitro/kv`                   |
| `nitro.storage` in `nuxt.config`             | `nitro.kv`                                        |
| `defineNitroPlugin`                          | `definePlugin` from `nitro`                       |
| `defineTask`                                 | `defineTask` from `nitro/task`                    |
| `setHeader(event, name, value)`              | `event.res.headers.set(name, value)`              |
| `readFormData(event)`                        | `event.req.formData()`                            |
| `isMethod(event, 'GET')`                     | `event.req.method === 'GET'`                      |
| `event.path`                                 | `event.url.pathname`, without the query string    |
| `event.node.req.headers['user-agent']`       | `event.req.headers.get('user-agent')`             |
| `createError({ statusCode, statusMessage })` | `createError({ status, statusText })`             |
| `error.statusCode`                           | `error.status`                                    |
| `defineCachedEventHandler`                   | `defineCachedHandler` from `nitro/cache`          |
| `defineCachedFunction`                       | `defineCachedFunction` from `nitro/cache`         |
| `getValidatedRouterParams`                   | `getValidatedRouterParams` from `nitro/h3`        |

`getRouterParam` and `getValidatedRouterParams` return the parameter still URL-encoded, pass
`{ decode: true }` to decode it.

Nitro v3 has no global `$fetch` in server code: a handler that calls it without importing it can
fail with `$fetch is not defined`. Call your own routes with `serverFetch(event, path)` from
`nuxt/server`. For other URLs, use `fetch`, or add `ofetch` to your `dependencies` (the version your
Nuxt release uses) and import it:

```ts
import { $fetch } from 'ofetch'
```

The layer's utils take a `RequestEvent` instead of an `H3Event`.

### Env values

Nitro v3 gives a `NUXT_*` override to the app as the raw string, v2 parsed it: `NUXT_FORCE_MFA=false`
would be the string `"false"`, which is truthy. The layer parses them back on startup, `true` and
`false` as booleans and numbers as numbers, for your own runtime config keys too. A value that only
looks like a number, such as `007` or a long numeric id, stays a string.

## Drizzle 1.0.0-rc.6

The layer uses `drizzle-orm` `1.0.0-rc.6`. Set `drizzle-orm` and `drizzle-kit` to `1.0.0-rc.6` and
`drizzle-seed` to `1.0.0-rc.5` (no rc.6 release yet) in your `package.json`.

drizzle-kit now stores snapshots in a new format and refuses to generate against the old ones.
Upgrade your migrations folder once, it rewrites the `snapshot.json` files and leaves the
`migration.sql` files as they are:

```sh
npx drizzle-kit up
```

A relational query (`db.query.….findMany`, `findFirst`) now throws on a `where` field that is
`undefined`, where it used to skip it. Use `EmptyFilter` for a filter that is optional:

```ts
import { EmptyFilter } from 'drizzle-orm/relations'

await db.query.authLogs.findMany({ where: { type: type ?? EmptyFilter } })
```

A relation filter that is an empty object (`where: { posts: {} }`) is now skipped. Use
`posts: true` for "has at least one".

See the [rc.4](https://github.com/drizzle-team/drizzle-orm/releases/tag/v1.0.0-rc.4),
[rc.5](https://github.com/drizzle-team/drizzle-orm/releases/tag/v1.0.0-rc.5) and
[rc.6](https://github.com/drizzle-team/drizzle-orm/releases/tag/v1.0.0-rc.6) release notes for the
rest, mostly other drivers and dialects.

## Database tables

The layer's tables are exported with an `auth` prefix, so a project table of the same name, like a
`users` or `logs`, can no longer replace one of them in `server/database/schema.ts`.

| v1              | v2                  |
| --------------- | ------------------- |
| `auth`          | `authUsers`         |
| `refreshTokens` | `authRefreshTokens` |
| `credentials`   | `authCredentials`   |
| `recoveryCodes` | `authRecoveryCodes` |
| `logs`          | `authLogs`          |

The relation from a refresh token, credential, recovery code or log to its user is `user`, not
`auth`. The user's own relations keep their names (`credentials`, `refreshTokens`,
`recoveryCodes`).

```ts
// v1
import { auth } from 'maxibase/layers/base/server/database/schema'
await db.query.auth.findFirst({ where: { id } })
await db.query.logs.findMany({ with: { auth: true } })

// v2
import { authUsers } from 'maxibase/layers/base/server/database/schema'
await db.query.authUsers.findFirst({ where: { id } })
await db.query.authLogs.findMany({ with: { user: true } })
```

A `relations.ts` entry that overrides one of these tables uses its new key, e.g. `authLogs: { … }`.

`GET /api/admin/logs` returns each log's user as `user`, not `auth`.

## Users

| v1                                                  | v2                                                                                      |
| --------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `getAuth(event)`, `getAuth(event, undefined, true)` | `requireAuthUser(event)`, `requireAuthUser(event, { withCredentials: true })`           |
| `getAuth(event, email, true)`                       | `findAuthUserByEmail(email, { withCredentials: true })`, `undefined` when there is none |
| `createAuth({ email }, event)`                      | `createAuthUser(event, { email })`, without an email the user is anonymous              |
| `setAuth({ id, email })`                            | `setAuthUserEmail(id, email)`                                                           |
| `setSession(event, user, false)`                    | `setSession(event, user, { refresh: false })`                                           |
| `revokeExpiredRefreshToken(date)`                   | `cleanRefreshTokens()`, the nightly `clean` task runs it                                |

`requireAuthUser` still throws a 401 without a session and a 404 when the user is gone.
`findAuthUserByEmail` no longer throws, so drop the `.catch` that turned its 404 into `null`:

```ts
// v1
const user = await getAuth(event, email).catch((error) => {
  if (error.statusCode === 404) return null
  throw error
})

// v2
const user = await findAuthUserByEmail(email)
```

## Access checks

The helpers that throw instead of returning `false` are named `require*`, and return what they
checked instead of `true`.

| v1                                    | v2                                                               |
| ------------------------------------- | ---------------------------------------------------------------- |
| `isAdmin(event)`                      | `requireAdmin(event)`, returns the session                       |
| `getOrganizationMember(event, orgId)` | `requireOrganizationMember(event, orgId)`                        |
| `isOrganizationMember(event, orgId)`  | `requireOrganizationMember(event, orgId)`                        |
| `isOrganizationAdmin(event, orgId)`   | `requireOrganizationAdmin(event, orgId)`, returns the membership |

The organization helpers live in your copy of `server/utils/organizations.ts` and
`server/database/access.ts`: update them from this repo.

In the new `access.ts`, every member of an organization can read, write and delete its files in
`o/{id}`, not only its admins. To keep them for admins, call `requireOrganizationAdmin` there instead
of `requireOrganizationMember`.

## Options objects

Functions with many parameters take an options object. The main value stays first.

```ts
// v1
await log('Email changed', { from, to }, undefined, 'security', event)
await sendEmailTemplate('otp', locale, { otp }, email)

// v2
await log('Email changed', { data: { from, to }, type: 'security', event })
await sendEmailTemplate('otp', { to: email, locale, params: { otp } })
```

### Server

| v1                                                                                   | v2                                                                                       |
| ------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `log(summary, data, origin, type, event)`                                            | `log(summary, { data, origin, type, event })`                                            |
| `sendEmail(to, subject, html, locale, attachments, bcc, params, replyTo, smtp)`      | `sendEmail({ to, subject, html, locale, params, attachments, bcc, replyTo, smtp })`      |
| `sendEmailTemplate(templateId, locale, params, to, attachments, bcc, replyTo, smtp)` | `sendEmailTemplate(templateId, { to, locale, params, attachments, bcc, replyTo, smtp })` |
| `uploadFile(event, file, path, isPrivate, maxAge)`                                   | `uploadFile(event, file, { path, isPrivate, maxAge })`                                   |
| `uploadStream(event, file, path, isPrivate, maxAge)`                                 | `uploadStream(event, file, { path, isPrivate, maxAge })`                                 |
| `getFile(event, path, isPrivate, expireIn, redirect)`                                | `getFile(event, path, { isPrivate, expireIn, redirect })`                                |
| `listFolder(event, path, isPrivate)`                                                 | `listFolder(event, path, { isPrivate })`                                                 |
| `deletePath(event, path, isPrivate)`                                                 | `deletePath(event, path, { isPrivate })`                                                 |
| `copyFile(event, src, dest, isPrivate, deleteSrc)`, same for `copyFiles`             | `copyFile(event, src, dest, { isPrivate, deleteSrc })`                                   |
| `createDatabaseBackup(name, dbUrl, dumpArgs, agePublicKey)`                          | `createDatabaseBackup(name, { dbUrl, dumpArgs, agePublicKey })`                          |

The S3 helpers take their options last, and `cache` is now `cacheControl`. `contentType` defaults to
`application/octet-stream`.

| v1                                                             | v2                                                                       |
| -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `uploadToS3(key, body, contentType, cache, isPrivate)`         | `uploadToS3(key, body, { contentType, cacheControl, isPrivate })`        |
| `uploadStreamToS3(key, body, contentType, cache, isPrivate)`   | `uploadStreamToS3(key, body, { contentType, cacheControl, isPrivate })`  |
| `initMultipartUploadToS3(key, contentType, isPrivate, cache)`  | `initMultipartUploadToS3(key, { contentType, cacheControl, isPrivate })` |
| `uploadPartToS3(key, body, uploadId, partNumber, isPrivate)`   | `uploadPartToS3(key, body, { uploadId, partNumber, isPrivate })`         |
| `completeMultipartUploadToS3(key, uploadId, parts, isPrivate)` | `completeMultipartUploadToS3(key, { uploadId, parts, isPrivate })`       |
| `deleteFromS3(path, isPrivate)`, same for `listFromS3`         | `deleteFromS3(path, { isPrivate })`                                      |
| `copyFromS3(src, dest, isPrivate, deleteSrc)`                  | `copyFromS3(src, dest, { isPrivate, deleteSrc })`                        |

### Client

| v1                                                          | v2                                                              |
| ----------------------------------------------------------- | --------------------------------------------------------------- |
| `uploadFiles(files, path, isPrivate, onProgress, maxAge)`   | `uploadFiles(files, { path, isPrivate, maxAge, onProgress })`   |
| `uploadInChunks(file, path, isPrivate, onProgress, maxAge)` | `uploadInChunks(file, { path, isPrivate, maxAge, onProgress })` |
| `deleteFiles(path, isPrivate)`                              | `deleteFiles(path, { isPrivate })`                              |
| `formatImage(file, maxHeight, format, quality)`             | `formatImage(file, { maxHeight, format, quality })`             |
| `appStore.notify(message, type, isSticky, params)`          | `appStore.notify(message, type, { isSticky, params })`          |

`isPrivate` is optional in `uploadFiles` and `uploadInChunks`, and defaults to `true`.

## Files are private by default

Every file function and route treats a file as private unless `isPrivate` is `false`. In v1, reading
(`getFile`, `GET /api/files/{path}`) and listing through the API (`GET /api/files`) defaulted to
public.

To read or list a public file through the API, pass the flag:

```ts
await getFile(event, path, { isPrivate: false })
await $fetch(`/api/files/${path}?isPrivate=false`)
```

The URLs the layer returns are unchanged: private files keep `?isPrivate=true`, public ones point to
`/files/…`, served by nginx or S3.

An upload is public only with `isPrivate=false`. In v1, the single-request upload also made a file
public for any other value than `true`.

## Direct uploads to S3

With S3 configured, `uploadFiles` uploads straight from the browser to the bucket with presigned
URLs. The bucket needs CORS rules allowing your site, see the README. To keep uploading through
your server, set `NUXT_PUBLIC_FILES_PRESIGN=false`.

## Translations: @nuxtjs/i18n

The layer uses `@nuxtjs/i18n` instead of `nuxt-i18n-micro`. Remove `nuxt-i18n-micro` from your
`package.json` if you added it.

### Files

Your translations move from `locales/` to `i18n/locales/`, one file per language. Merge each
`locales/pages/{page}/{lang}.json` into `i18n/locales/{lang}.json`: page files no longer load on their
own, a language loads all its keys at once. Then declare your files in your config:

```ts
i18n: {
  locales: [
    { code: 'en', language: 'en', file: 'en.json' },
    { code: 'fr', language: 'fr', file: 'fr.json' },
  ],
}
```

Repeat `language`: a locale declared without it erases the layer's, and the pages lose their `lang`,
`hreflang` and `og:locale`.

They are still merged on top of the layer's, key by key, nested keys included. For a language the
layer doesn't ship, your file needs all the layer's keys too, see
`node_modules/maxibase/layers/base/i18n/locales/en.json`.

The layer's page keys are grouped by page, so that a key of yours with the same name, like `title`,
doesn't replace one of the layer's pages. To override one, nest it under its group:

| v1                                           | v2                              |
| -------------------------------------------- | ------------------------------- |
| `locales/pages/signin/{lang}.json`, `title`  | `signin.title`                  |
| `locales/pages/user-auth/{lang}.json`, `2fa` | `userAuth.2fa`                  |
| `authCheck.code`, `authCheck.password`       | `code`, `password`, shared ones |

`codeInvalid` is removed, nothing used it.

### Config

| v1                               | v2                                                       |
| -------------------------------- | -------------------------------------------------------- |
| `{ code: 'en', disabled: true }` | `bundle: { onlyLocales: ['fr'] }`, the languages to keep |
| `{ code: 'fr', iso: 'fr-FR' }`   | `{ code: 'fr', language: 'fr' }`                         |
| `localeCookie: 'user-locale'`    | `detectBrowserLanguage: { cookieKey: 'user-locale' }`    |
| `translationDir: 'locales'`      | removed, files are in `i18n/locales`                     |

The browser language is detected on the first visit to `/` only, then the cookie keeps the choice.
Route rules still apply to the prefixed routes: `/admin/**` also covers `/fr/admin/**`.

Set `i18n.baseUrl` to your site URL in `nuxt.config.ts`, `NUXT_PUBLIC_I18N_BASE_URL` overrides it. It
is used in the links for search engines (`canonical`, `hreflang`). Leave it unset if the app serves
several domains: the links then use the domain of the request, and the console warns that `baseUrl` is
required. Behind a proxy, forward `Host` and `X-Forwarded-Proto`.

The layer adds these links in a plugin. If you have your own `app/app.vue`, remove
`useHead(useLocaleHead())` from it.

### Code

| v1                                         | v2                                                        |
| ------------------------------------------ | --------------------------------------------------------- |
| `const { $t } = useI18n()`                 | `const { t } = useI18n()`, `$t` stays global in templates |
| `$getLocale()`                             | `locale.value`, from `useI18n()`                          |
| `$getLocales()`                            | `locales.value`, from `useI18n()`                         |
| `$switchLocale(code)`                      | `setLocale(code)`, from `useI18n()`                       |
| `$tc(key, count)`                          | `$t(key, count)`                                          |
| `$tn(number)`, `$td(date)`                 | `$n(number)`, `$d(date)`                                  |
| `<I18nLink :to="{ name: 'index' }">`       | `<NuxtLinkLocale :to="{ name: 'index' }">`                |
| `navigateTo('/signin')`                    | `navigateTo(useLocalePath()('/signin'))`                  |
| `to.name === 'signin'`                     | `useRouteBaseName()(to) === 'signin'`                     |
| `useI18n()` outside setup, in a util       | `useNuxtApp().$i18n`                                      |
| `useLocaleServerMiddleware(event).current` | `getRequestLocale(event)`, from the layer                 |

Route names carry the language, `index___en`: a `NuxtLink` to `{ name: 'index' }` no longer
resolves, use `NuxtLinkLocale`. A plain path without the prefix opens the default language. Update
your copy of `app/components/TheHeader.vue`, it used `I18nLink`.

## Deploy scripts

The deploy scripts read the SSH key from `SSH_KEY`, not `SSH_KEY_NAME`: rename it in your `.env`.
Otherwise ssh only tries its default keys, and the deploy usually fails with `Permission denied`.
`SSH_KEY` takes a file name in `~/.ssh` as before, a path starting with `~/` or `/`, or nothing to
rely on ssh-agent, `~/.ssh/config` or Tailscale SSH.

Without `SERVER_HOST` in your `.env`, the app now listens on `172.17.0.1`, the address of `docker0`,
instead of `0.0.0.0`. A proxy in Docker reaches it as `host.docker.internal`. Set `SERVER_HOST` to
`127.0.0.1` for a proxy that runs on the server itself and connects to that address, or to an address
of the server that the proxy can reach when it runs on another machine.

## Other changes

- An IP is refused on the routes that check a password or a code after 20 wrong ones in an hour,
  even with the right one. When many users share an IP, like a company network, raise
  `NUXT_RATE_LIMIT_FAILED_AUTH_LIMIT` so that one of them cannot block the others.

- Pages send a `Content-Security-Policy` that only runs the app's own scripts, so an injected
  `<script>` or `onclick` does nothing. It uses Nuxt's `csp` option, set at build time. A script added
  with `useHead`, or loaded by one of the app's scripts, is allowed. On a cached or prerendered page,
  a script from another origin, like Stripe.js or analytics, needs that origin in the directive:

  ```ts
  csp: { directives: { 'script-src': ["'strict-dynamic'", 'https://js.stripe.com'] } }
  ```

  In your `nuxt.config.ts`, `csp: false` turns it off and `csp: true` uses Nuxt's stricter defaults,
  which also restrict styles, images, connections and embedding.

- Changing a password writes a `security` log and emails the user the new `passwordChanged`
  template. `POST /api/auth` accepts a `locale` for it.
- Adding or removing a passkey or TOTP writes a `security` log. From a device first signed in less
  than 7 days ago, or at an unknown date, it also emails the user the new `secondFactorAdded` or
  `secondFactorRemoved` template.
- The authentication page lists the devices signed in to the account, and each can be signed out on
  its own (`DELETE /api/auth/device`). A device signed in before the update shows as unknown until
  its refresh token is rotated, and has no date until its next sign-in. The list stores
  and shows IP addresses.
- `NUXT_STORE_IP=false` keeps only the start of the IP addresses in the logs and the list of
  devices, with a hash keyed with `NUXT_APP_SECRET` to tell whether two are the same:
  `198.51.#a1b2c3d4e5f6`. IPv6 addresses are compared by network (/64). Users only see `198.51.…`.
  Only the logs of admins keep the full address. Rate limiting still uses it, in memory.
  Addresses already stored are kept until their log or refresh token is deleted or rotated.
- The `provider` class for buttons in the `AuthCheck` slots is now `signin-method`.
- A new passkey is named after its provider and the date, like `Apple Passwords 2026-12-19`, or only
  the date when the provider is unknown. The server looks it up in a list on GitHub, and does without
  it after 3 seconds. A passkey name can have 64 characters instead of 32.
- The nightly `clean` task deletes expired refresh tokens.
- `log` keeps at most 100 rows a day (UTC) with the same summary, origin and type. Further ones
  that day increment the `count` of the latest row, which then describes the last occurrence. On the
  100th, the admins get the new `logAlert` email.
  `security` logs are always kept in full.
- The admin logs search escapes `\`, which Postgres reads as the `LIKE` escape character.
- `/dev/email/{template}` is removed from production builds rather than checked at runtime.
