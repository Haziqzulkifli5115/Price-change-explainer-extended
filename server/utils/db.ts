import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres'
import { sql } from 'drizzle-orm'
import pg from 'pg'
import * as schema from '../db/schema'

// One connection pool per server process, created on first use.
// The rest of the code only sees `Db` (a Drizzle database), not the driver,
// so a different driver (e.g. PGlite for the Windows installer) can be swapped in here.
export type Db = NodePgDatabase<typeof schema>

let pool: pg.Pool | undefined
let db: Db | undefined

export function useDb(): Db {
  if (!db) {
    const { databaseUrl } = useRuntimeConfig()
    if (!databaseUrl) throw new Error('NUXT_DATABASE_URL is not set')
    pool = new pg.Pool({
      connectionString: databaseUrl,
      max: 10,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 30_000,
    })
    // An idle client losing its connection must not crash the process.
    pool.on('error', err => logger.error('db pool error', { err: err.message }))
    db = drizzle(pool, { schema })
  }
  return db
}

// Used by /api/health: a trivial query that proves the database answers.
export async function pingDb(): Promise<void> {
  await useDb().execute(sql`select 1`)
}

export async function closeDb(): Promise<void> {
  if (pool) {
    await pool.end()
    pool = undefined
    db = undefined
  }
}
