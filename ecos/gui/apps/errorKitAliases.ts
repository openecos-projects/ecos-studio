import { fileURLToPath } from 'node:url'

// Use the mirrored sources without requiring a separate error-kit build.
export const errorKitAliases = {
  '@ecos/error-core/arbitration': fileURLToPath(
    new URL('../packages/error-core/src/arbitration.ts', import.meta.url),
  ),
  '@ecos/error-core/privacy': fileURLToPath(
    new URL('../packages/error-core/src/privacy.ts', import.meta.url),
  ),
  '@ecos/error-core': fileURLToPath(
    new URL('../packages/error-core/src/index.ts', import.meta.url),
  ),
  '@ecos/error-ui': fileURLToPath(
    new URL('../packages/error-ui/src/index.ts', import.meta.url),
  ),
}
