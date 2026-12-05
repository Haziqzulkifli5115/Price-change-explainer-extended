// Shared start-up for the account scripts: loads .env, opens the database, applies migrations.
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import pg from 'pg'
import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import * as schema from '../server/db/schema'
import type { Db } from '../server/db/types'

export async function openDb(): Promise<{ db: Db, close: () => Promise<void> }> {
  if (existsSync('.env') && typeof process.loadEnvFile === 'function') process.loadEnvFile('.env')
  const url = process.env.NUXT_DATABASE_URL?.trim()
  if (!url) throw new Error('NUXT_DATABASE_URL is not set (see .env.example)')
  const pool = new pg.Pool({ connectionString: url, max: 2 })
  const db = drizzle(pool, { schema })
  await migrate(db, { migrationsFolder: resolve(process.env.NUXT_MIGRATIONS_DIR?.trim() || 'server/db/migrations') })
  return { db, close: () => pool.end() }
}
