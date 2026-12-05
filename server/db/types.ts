import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type * as schema from './schema'

// The database type the rest of the code sees. Kept free of Nuxt auto-imports so that
// command-line scripts (scripts/import.ts) and tests can use it too.
export type Db = NodePgDatabase<typeof schema>

/** The database or an open transaction: functions that write take this, so callers can group writes. */
export type DbOrTx = Db | Parameters<Parameters<Db['transaction']>[0]>[0]
