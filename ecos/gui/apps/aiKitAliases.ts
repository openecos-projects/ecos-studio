import { fileURLToPath } from 'node:url'

// Use the mirrored sources without requiring a separate AI kit build.
export const aiKitAliases = {
  // Vite matches the first prefix, so exported subpaths precede the entry point.
  '@ecos/ai-core/rtl-studio': fileURLToPath(
    new URL('../packages/ai-core/src/rtlStudio.ts', import.meta.url),
  ),
  '@ecos/ai-core/closure': fileURLToPath(
    new URL('../packages/ai-core/src/closureRecipes.ts', import.meta.url),
  ),
  '@ecos/ai-core/intake': fileURLToPath(
    new URL('../packages/ai-core/src/intake.ts', import.meta.url),
  ),
  '@ecos/ai-core/diagnosis': fileURLToPath(
    new URL('../packages/ai-core/src/diagnosis.ts', import.meta.url),
  ),
  '@ecos/ai-core/playbook': fileURLToPath(
    new URL('../packages/ai-core/src/playbook.ts', import.meta.url),
  ),
  '@ecos/ai-core/ppa': fileURLToPath(
    new URL('../packages/ai-core/src/ppaSolver.ts', import.meta.url),
  ),
  '@ecos/ai-core/autopilot': fileURLToPath(
    new URL('../packages/ai-core/src/autopilot.ts', import.meta.url),
  ),
  '@ecos/ai-core/tuning': fileURLToPath(
    new URL('../packages/ai-core/src/tuning.ts', import.meta.url),
  ),
  '@ecos/ai-core/demos': fileURLToPath(
    new URL('../packages/ai-core/src/demoTemplates.ts', import.meta.url),
  ),
  '@ecos/ai-core': fileURLToPath(
    new URL('../packages/ai-core/src/index.ts', import.meta.url),
  ),
  '@ecos/ai-ui': fileURLToPath(new URL('../packages/ai-ui/src', import.meta.url)),
}
