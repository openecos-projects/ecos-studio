import { fileURLToPath } from 'node:url'

// Use the mirrored sources without requiring a separate AI kit build.
export const aiKitAliases = {
  '@ecos/ai-core': fileURLToPath(
    new URL('../packages/ai-core/src/index.ts', import.meta.url),
  ),
  '@ecos/ai-ui': fileURLToPath(new URL('../packages/ai-ui/src', import.meta.url)),
}
