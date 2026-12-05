import { defineConfig } from 'drizzle-kit'

// Used by drizzle-kit only (generating migrations). The app itself runs the
// generated SQL at startup, see server/plugins/01.migrate.ts.
export default defineConfig({
  dialect: 'postgresql',
  schema: './server/db/schema.ts',
  out: './server/db/migrations',
  dbCredentials: {
    url: process.env.NUXT_DATABASE_URL ?? '',
  },
  strict: true,
  verbose: true,
})
