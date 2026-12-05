// https://nuxt.com/docs/api/configuration/nuxt-config
import pkg from './package.json'

export default defineNuxtConfig({
  compatibilityDate: '2025-07-15',
  devtools: { enabled: true },
  modules: ['@nuxt/eslint', '@nuxt/ui', 'nuxt-auth-utils'],
  css: ['~/assets/css/main.css'],

  // Every setting comes from an environment variable with the NUXT_ prefix
  // (e.g. NUXT_DATABASE_URL -> runtimeConfig.databaseUrl).
  // Everything here is private (server only). Nothing secret goes under `public`.
  // The session secret is NUXT_APP_SECRET (Nuxt's appSecret; nuxt-auth-utils derives its key from it).
  runtimeConfig: {
    appVersion: pkg.version,
    databaseUrl: '',
    // Folder with the drizzle-kit SQL migrations, relative to the working directory.
    migrationsDir: 'server/db/migrations',
    // nuxt-auth-utils session cookie. `secure` is set at start-up from NUXT_COOKIE_SECURE.
    session: {
      name: 'pcx-session',
      maxAge: 60 * 60 * 8, // 8 hours, then sign in again
      cookie: { sameSite: 'strict', httpOnly: true, secure: true },
    },
    cookieSecure: true, // NUXT_COOKIE_SECURE: true in production behind HTTPS; false only for plain-http local use
    trustProxy: false, // NUXT_TRUST_PROXY: true only behind a reverse proxy that sets X-Forwarded-*
    demoMode: false, // NUXT_DEMO_MODE: allows `npm run seed:demo`
    largeChangePct: 30, // NUXT_LARGE_CHANGE_PCT: a submitted price changing by more than this % is flagged
    llmApiKey: '',
    llmModel: '',
    legacyExportsDir: '',
    legacyCompanyDir: '',
    public: {},
  },

  // @nuxt/ui: no web fonts, and icons only from the installed @iconify-json/lucide set, served by
  // this app (/api/_nuxt_icon); never fetched from the Iconify API (privacy, offline installer).
  ui: { fonts: false },
  icon: { fallbackToApi: false },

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
