import {
  mkdtemp,
  mkdir,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyStudioMeta } from '@ecos-studio/shared'
import { StudioMetaService } from './studioMetaService'

describe('StudioMetaService', () => {
  let root: string
  let service: StudioMetaService

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'ecos-studio-meta-'))
    service = new StudioMetaService()
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('returns empty metadata for absent and corrupt JSON', async () => {
    expect(await service.read(root)).toEqual(createEmptyStudioMeta())
    await mkdir(join(root, '.ecos'))
    await writeFile(join(root, '.ecos', 'studio_meta.json'), '{broken')
    expect(await service.read(root)).toEqual(createEmptyStudioMeta())
  })

  it('serializes concurrent partial edits and leaves no temporary files', async () => {
    const annotation = { tags: ['exploration'], note: 'Keep', pinned: true }
    await writeFile(join(root, 'workspace.yaml'), 'untouched')
    await Promise.all([
      service.update(root, { specTargets: { minSetupWnsNs: 0 } }),
      service.update(root, { workspaceAnnotations: { ws_1: annotation } }),
      service.update(root, { specTargets: { maxDrcCount: 0 } }),
    ])
    const result = await service.read(root)
    expect(result).toMatchObject({
      schemaVersion: 1,
      specTargets: { minSetupWnsNs: 0, maxDrcCount: 0 },
      workspaceAnnotations: { ws_1: annotation },
    })
    expect(Date.parse(result.updatedAt)).toBeGreaterThan(0)
    expect(await readdir(join(root, '.ecos'))).toEqual(['studio_meta.json'])
    expect(await readFile(join(root, 'workspace.yaml'), 'utf8')).toBe('untouched')
  })

  it('validates root and rejects symlinked metadata locations', async () => {
    await expect(service.read('relative')).rejects.toThrow('absolute project directory')
    await expect(
      service.update(`${root}/../${root.split('/').at(-1)}`, {}),
    ).rejects.toThrow('normalized')
    const outside = join(root, 'other')
    await mkdir(outside)
    await symlink(outside, join(root, '.ecos'), 'dir')
    await expect(service.update(root, {})).rejects.toThrow(
      'Invalid Studio metadata directory',
    )
    expect(await readdir(outside)).toEqual([])
  })

  it('guards deletion and archive with the same lock as metadata updates', async () => {
    const action = vi.fn(async () => 'deleted')
    await service.update(root, {
      workspaceAnnotations: { a: { tags: [], note: '', pinned: true } },
    })
    await expect(service.withUnpinnedWorkspace(root, 'a', action)).rejects.toThrow(
      'Unlock workspace',
    )
    expect(action).not.toHaveBeenCalled()
    await service.update(root, {
      workspaceAnnotations: { a: { tags: [], note: '', pinned: false } },
    })
    await expect(service.withUnpinnedWorkspace(root, 'a', action)).resolves.toBe(
      'deleted',
    )
  })

  it('preserves extensions and refuses to overwrite a newer schema', async () => {
    await mkdir(join(root, '.ecos'))
    const path = join(root, '.ecos', 'studio_meta.json')
    await writeFile(path, JSON.stringify({ schemaVersion: 1, extension: 'retained' }))
    await service.update(root, { specTargets: null })
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({
      extension: 'retained',
    })
    await writeFile(path, JSON.stringify({ schemaVersion: 2, extension: 'retained' }))
    await expect(service.update(root, {})).rejects.toThrow('newer version')
    expect(JSON.parse(await readFile(path, 'utf8')).schemaVersion).toBe(2)
  })
})
