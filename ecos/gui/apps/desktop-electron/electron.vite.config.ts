/// <reference types="vitest/config" />
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import tailwindcss from '@tailwindcss/vite'
import { aiKitAliases } from '../aiKitAliases'
import { errorKitAliases } from '../errorKitAliases'
import { createRendererViteConfig, rendererVueOptions } from '../rendererViteConfig'

const packageRoot = fileURLToPath(new URL('.', import.meta.url))
const guiRoot = resolve(packageRoot, '../..')
const rendererRoot = resolve(packageRoot, '../renderer')
const workspaceRoot = resolve(guiRoot, '..')
const bundledMainDeps = ['@ecos-studio/shared', '@ecos/ai-core', '@ecos/error-core']
const bundledPreloadDeps = ['@ecos-studio/shared', '@ecos/ai-core', '@ecos/error-core']
const workspacePackageAliases = {
  ...aiKitAliases,
  ...errorKitAliases,
  '@ecos-studio/shared': resolve(guiRoot, 'packages/shared/src/index.ts'),
}

export default defineConfig(({ command, mode }) => {
  return {
    main: {
      resolve: {
        alias: workspacePackageAliases,
      },
      build: {
        externalizeDeps: {
          exclude: bundledMainDeps,
        },
        outDir: resolve(packageRoot, 'dist/main'),
        emptyOutDir: true,
        lib: {
          entry: {
            index: resolve(packageRoot, 'electron/main/index.ts'),
            runnerEntry: resolve(
              packageRoot,
              'electron/services/aiRunner/runnerEntry.ts',
            ),
          },
          formats: ['es'],
        },
        rollupOptions: {
          external: ['electron', /^node:.*/],
        },
      },
    },
    preload: {
      resolve: {
        alias: workspacePackageAliases,
      },
      build: {
        externalizeDeps: {
          exclude: bundledPreloadDeps,
        },
        outDir: resolve(packageRoot, 'dist/preload'),
        emptyOutDir: false,
        lib: {
          entry: resolve(packageRoot, 'electron/preload/index.ts'),
          formats: ['cjs'],
        },
        rollupOptions: {
          external: ['electron', /^node:.*/],
        },
      },
    },
    renderer: {
      ...createRendererViteConfig({
        command,
        mode,
        plugins: [vue(rendererVueOptions), tailwindcss()],
        root: rendererRoot,
        aliasTarget: resolve(rendererRoot, 'src'),
        fsAllow: [workspaceRoot],
        build: {
          outDir: resolve(packageRoot, 'dist/renderer'),
          emptyOutDir: false,
          input: resolve(rendererRoot, 'index.html'),
        },
      }),
    },
  }
})
