import { defineConfig } from 'vitest/config'
import { resolveE2EParallelConfig } from './e2e/support/e2eWorkers'

// Product e2e: drives the built app through the preload API against real
// sidecars and the real PDK. Files use the `.e2e.ts` suffix so the default
// unit-test run never picks them up.
export default defineConfig({
  test: {
    include: ['e2e/**/*.e2e.ts'],
    environment: 'node',
    ...resolveE2EParallelConfig(process.env.ECOS_E2E_WORKERS),
    testTimeout: Number(process.env.ECOS_E2E_TEST_TIMEOUT_MS ?? 45 * 60_000),
    hookTimeout: 10 * 60_000,
  },
})
