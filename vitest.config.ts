import { resolve } from 'node:path'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: { alias: { '@shared': resolve(import.meta.dirname, 'src/shared') } },
  test: {
    include: process.env.AGENTDOCK_LIVE ? ['tests/live/**/*.test.ts'] : ['tests/unit/**/*.test.ts'],
    testTimeout: process.env.AGENTDOCK_LIVE ? 240_000 : 30_000,
    hookTimeout: 60_000,
  },
})
