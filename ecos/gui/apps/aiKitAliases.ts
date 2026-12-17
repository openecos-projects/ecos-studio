import { fileURLToPath } from 'node:url'

// Use the mirrored sources without requiring a separate AI kit build.
export const aiKitAliases = {
  // Vite matches the first prefix, so exported subpaths precede the entry point.
  '@ecos/ai-core/diagnosis': fileURLToPath(
    new URL('../packages/ai-core/src/diagnosis.ts', import.meta.url),
  ),
  '@ecos/ai-core/playbook': fileURLToPath(
    new URL('../packages/ai-core/src/playbook.ts', import.meta.url),
  ),
  '@ecos/ai-core': fileURLToPath(
    new URL('../packages/ai-core/src/index.ts', import.meta.url),
  ),
  '@ecos/ai-ui': fileURLToPath(new URL('../packages/ai-ui/src', import.meta.url)),
}
