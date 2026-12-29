import { describe, expect, it } from 'vitest'
import electronViteConfig from '../electron.vite.config'

describe('desktop electron build config', () => {
  it('bundles workspace packages into main and preload builds instead of externalizing them', () => {
    const resolvedConfig =
      typeof electronViteConfig === 'function'
        ? electronViteConfig({
            command: 'build',
            isPreview: false,
            mode: 'production',
          })
        : electronViteConfig

    for (const target of [resolvedConfig.main, resolvedConfig.preload]) {
      expect(target?.build?.externalizeDeps).toMatchObject({
        exclude: ['@ecos-studio/shared', '@ecos/ai-core', '@ecos/error-core'],
      })
      expect(target?.resolve?.alias).toMatchObject({
        '@ecos-studio/shared': expect.stringContaining('/packages/shared/src/index.ts'),
        '@ecos/ai-core': expect.stringContaining('/packages/ai-core/src/index.ts'),
        '@ecos/error-core': expect.stringContaining('/packages/error-core/src/index.ts'),
      })
    }
  })

  it('keeps the Electron main bundle as ESM', () => {
    const resolvedConfig =
      typeof electronViteConfig === 'function'
        ? electronViteConfig({
            command: 'build',
            isPreview: false,
            mode: 'production',
          })
        : electronViteConfig

    expect(resolvedConfig.main?.build?.lib).toEqual(
      expect.objectContaining({
        entry: expect.objectContaining({
          index: expect.stringContaining('/electron/main/index.ts'),
          runnerEntry: expect.stringContaining(
            '/electron/services/aiRunner/runnerEntry.ts',
          ),
        }),
        formats: ['es'],
      }),
    )
  })

  it('lets the renderer dev server pick a free port after the preferred port', () => {
    const resolvedConfig =
      typeof electronViteConfig === 'function'
        ? electronViteConfig({
            command: 'serve',
            isPreview: false,
            mode: 'development',
          })
        : electronViteConfig

    expect(resolvedConfig.renderer?.server).toEqual(
      expect.objectContaining({
        port: 1420,
        strictPort: false,
      }),
    )
  })
})
