import { drizzle } from 'drizzle-orm/node-postgres'
import { reset } from 'drizzle-seed'
import { existsSync } from 'node:fs'
import * as schema from './schema'

// NUXT_DB from the project's .env, a variable already set in the environment wins
if (existsSync('.env')) process.loadEnvFile()

async function seed() {
  const url = new URL(process.env.NUXT_DB!)
  const db = drizzle(url.toString())

  if (process.argv.includes('--reset')) {
    if (
      !['localhost', '127.0.0.1', '172.17.0.1'].includes(url.hostname) &&
      !process.argv.includes('--force')
    )
      throw new Error(`Refusing to reset non-local database ${url.hostname} (pass --force)`)
    await reset(db, schema)
  }
}

seed()
