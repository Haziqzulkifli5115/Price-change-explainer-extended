// https://nuxt.com/docs/api/configuration/nuxt-config
import pkg from './package.json'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@nuxt/eslint'],

  // Every setting comes from an environment variable with the NUXT_ prefix
  // (e.g. NUXT_DATABASE_URL -> runtimeConfig.databaseUrl).
  // Everything here is private (server only). Nothing secret goes under `public`.
  runtimeConfig: {
    appVersion: pkg.version,
    databaseUrl: '',
    // Folder with the drizzle-kit SQL migrations, relative to the working directory.
    migrationsDir: 'server/db/migrations',
    session: {
      password: '', // NUXT_SESSION_PASSWORD, used by nuxt-auth-utils later
    },
    llmApiKey: '',
    llmModel: '',
    legacyExportsDir: '',
    legacyCompanyDir: '',
    public: {},
  },

  nitro: {
    preset: 'node-server',
  },

  typescript: {
    strict: true,
    // Also type-check the command-line scripts and the tests (plain Node, no auto-imports).
    nodeTsConfig: {
      include: ['../scripts/**/*.ts', '../sample_data/**/*.ts', '../tests/**/*.ts', '../vitest.config.ts', '../drizzle.config.ts'],
    },
  },
})
