import { afterEach, describe, expect, it } from 'vitest'
import { chmod, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { SettingsStore } from './settingsStore'

const tempDirectories: string[] = []

async function createTempDir(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix))
  tempDirectories.push(directory)
  return directory
}

describe('SettingsStore', () => {
  afterEach(async () => {
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it('persists values and removes deleted keys', async () => {
    const directory = await createTempDir('ecos-settings-')
    const store = new SettingsStore({
      filePath: join(directory, 'settings.json'),
    })

    await store.set('recent_projects', [{ id: 'demo', path: '/tmp/demo' }])

    await expect(store.get('recent_projects')).resolves.toEqual([
      { id: 'demo', path: '/tmp/demo' },
    ])

    await store.delete('recent_projects')

    await expect(store.get('recent_projects')).resolves.toBeNull()
  })

  it.skipIf(process.platform === 'win32')(
    'replaces settings with POSIX mode 0600',
    async () => {
      const directory = await createTempDir('ecos-settings-')
      const filePath = join(directory, 'settings.json')
      await writeFile(filePath, '{}')
      await chmod(filePath, 0o644)

      await new SettingsStore({ filePath }).set('ui.zoomFactor', 1.25)
      expect((await stat(filePath)).mode & 0o777).toBe(0o600)
    },
  )

  it('preserves concurrent updates to different keys', async () => {
    const directory = await createTempDir('ecos-settings-')
    const store = new SettingsStore({
      filePath: join(directory, 'settings.json'),
    })

    await Promise.all([
      store.set('recent_projects', [{ id: 'demo', path: '/tmp/demo' }]),
      store.set('current_project_path', '/tmp/demo'),
    ])

    await expect(store.get('recent_projects')).resolves.toEqual([
      { id: 'demo', path: '/tmp/demo' },
    ])
    await expect(store.get('current_project_path')).resolves.toBe('/tmp/demo')
  })
})
