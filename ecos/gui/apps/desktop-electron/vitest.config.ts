import { defineConfig } from 'vitest/config'
import { aiKitAliases } from '../aiKitAliases'
import { errorKitAliases } from '../errorKitAliases'

export default defineConfig({
  resolve: { alias: { ...aiKitAliases, ...errorKitAliases } },
})
