import { defineConfig } from 'vitest/config'
import { aiKitAliases } from '../aiKitAliases'

export default defineConfig({
  resolve: { alias: aiKitAliases },
})
