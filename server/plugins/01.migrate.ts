import { resolve } from 'node:path'
import { migrate } from 'drizzle-orm/node-postgres/migrator'

// Applies any pending drizzle-kit migrations when the server starts, and closes the
// database pool on shutdown (Nitro calls the 'close' hook on SIGTERM/SIGINT).
//
// If the database is not reachable, it retries for about 30 seconds and then exits
// with an error, so Docker's restart policy can try again. Starting without the schema
// would give confusing errors later.
const ATTEMPTS = 10
const DELAY_MS = 3000

export default defineNitroPlugin(async (nitroApp) => {
  nitroApp.hooks.hook('close', async () => {
    logger.info('shutdown: closing database pool')
    await closeDb()
  })

  // `nuxt build` prerenders and `nuxt typecheck` does not start the server; only migrate when serving.
  if (import.meta.prerender) return

  const { migrationsDir, databaseUrl } = useRuntimeConfig()
  configureDb(databaseUrl)
  const migrationsFolder = resolve(process.cwd(), migrationsDir)

  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await migrate(useDb(), { migrationsFolder })
      logger.info('migrations applied', { migrationsFolder })
      return
    }
    catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logger.warn('migrations failed', { attempt, of: ATTEMPTS, err: message })
      if (attempt === ATTEMPTS) {
        logger.error('giving up: database not ready or migration error, exiting')
        process.exit(1)
      }
      await new Promise(r => setTimeout(r, DELAY_MS))
    }
  }
})
