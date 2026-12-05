import { defineConfig } from 'vitest/config'

// Unit/integration tests run in plain Node: no browser, no real AI, no real database.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    exclude: ['tests/e2e/**', 'node_modules/**'],
  },
})
