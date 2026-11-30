import { mkdir, mkdtemp, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  createdProjectRoot,
  projectRootBeforeInit,
  removeCreatedProjectRoot,
} from './createdProjectRoot'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  )
})

async function parent(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ecos-created-project-'))
  roots.push(root)
  return root
}

/** What `ecc init` leaves behind. */
async function initProject(root: string, workspaces: unknown[] = []): Promise<void> {
  await mkdir(join(root, 'rtl'), { recursive: true })
  await writeFile(join(root, 'ecc.toml'), '[design]\nname = "gcd"\n')
  await writeFile(join(root, 'rtl', 'gcd.v'), 'module gcd; endmodule\n')
  await writeFile(
    join(root, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'proj_demo_ab12cd34ef56',
      name: 'Demo',
      design_name: 'gcd',
      root_path: root,
      base_design: {},
      objectives: {},
      workspaces,
    }),
  )
}

describe('Project root created for a Workspace', () => {
  it('reports whether ecc init will write everything below the root', async () => {
    const base = await parent()
    await mkdir(join(base, 'empty'))
    await mkdir(join(base, 'used'))
    await writeFile(join(base, 'used', 'notes.txt'), 'keep')
    await writeFile(join(base, 'file'), '')

    expect(await projectRootBeforeInit(join(base, 'absent'))).toBe('absent')
    expect(await projectRootBeforeInit(join(base, 'empty'))).toBe('empty')
    expect(await projectRootBeforeInit(join(base, 'used'))).toBeNull()
    expect(await projectRootBeforeInit(join(base, 'file'))).toBeNull()
  })

  it('removes a root that was absent before init', async () => {
    const base = await parent()
    const root = join(base, 'demo')
    await initProject(root)
    const created = await createdProjectRoot('absent', root)

    expect(await removeCreatedProjectRoot(root, created)).toBe(true)
    expect(await readdir(base)).toEqual([])
  })

  it('leaves a root that was empty before init empty', async () => {
    const base = await parent()
    const root = join(base, 'demo')
    await initProject(root)
    const created = await createdProjectRoot('empty', root)

    expect(await removeCreatedProjectRoot(root, created)).toBe(true)
    expect(await readdir(root)).toEqual([])
  })

  it('keeps a Project whose Manifest declares a Workspace', async () => {
    const base = await parent()
    const root = join(base, 'demo')
    await initProject(root, [
      { workspace_id: 'ws_1', workspace_path: join(root, 'ws_1'), status: 'created' },
    ])
    const created = await createdProjectRoot('absent', root)

    expect(await removeCreatedProjectRoot(root, created)).toBe(false)
    expect((await readdir(root)).sort()).toEqual(['ecc.toml', 'project.json', 'rtl'])
  })

  it('keeps the directory when the requested root now resolves elsewhere', async () => {
    const base = await parent()
    const root = join(base, 'demo')
    await initProject(root)
    const created = await createdProjectRoot('absent', root)
    await rename(root, join(base, 'moved'))
    await initProject(join(base, 'other'))
    await symlink(join(base, 'other'), root)

    expect(await removeCreatedProjectRoot(root, created)).toBe(false)
    expect((await readdir(base)).sort()).toEqual(['demo', 'moved', 'other'])
  })

  it('keeps a different directory created at the same path', async () => {
    const base = await parent()
    const root = join(base, 'demo')
    await initProject(root)
    const created = await createdProjectRoot('absent', root)
    await rename(root, join(base, 'moved'))
    await initProject(root)

    expect(await removeCreatedProjectRoot(root, created)).toBe(false)
    expect((await readdir(base)).sort()).toEqual(['demo', 'moved'])
  })
})
