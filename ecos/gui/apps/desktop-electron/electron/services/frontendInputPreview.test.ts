import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, vi } from 'vitest'
import type { FrontendInputs } from '@ecos-studio/shared'
import { inspectFrontendInputs, readFrontendInput } from './frontendInputPreview'

function report(root: string): FrontendInputs {
  return {
    root,
    kind: 'project_inputs',
    design_kind: 'generic_rtl',
    layout: 'project',
    design: 'demo',
    top: 'unit',
    clock: 'clk',
    runs: [],
    defines: [],
    extensions: [],
    unsupported: [],
    files: [],
  }
}

it('limits previews to regular declared files and confirms external paths', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'project preview '))
  try {
    const root = join(dir, 'root')
    await mkdir(root)
    const inputs = report(root)
    const local = join(root, 'unit.sv')
    const external = join(dir, 'other.sv')
    const link = join(root, 'link.sv')
    await writeFile(local, 'module unit; endmodule')
    await writeFile(external, 'external')
    await symlink(external, link)
    inputs.files = [local, external, link].map((path) => ({
      path,
      origin: 'demo.f',
      role: 'source',
    }))
    const approve = vi.fn(async () => false)
    expect(await readFrontendInput(inputs, local, approve)).toContain('module unit')
    await expect(readFrontendInput(inputs, link, approve)).rejects.toThrow(/changed/)
    await expect(
      readFrontendInput(inputs, join(root, 'unlisted.sv'), approve),
    ).rejects.toThrow(/Select/)
    expect(approve).not.toHaveBeenCalled()
    await expect(readFrontendInput(inputs, external, approve)).rejects.toThrow(/declined/)
    expect(approve).toHaveBeenCalledWith(external)
    expect(await readFrontendInput(inputs, external, async () => true)).toBe('external')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('validates the RPC response and grants only explicitly accepted filelists', async () => {
  const root = process.cwd()
  const answer = report(root)
  const inspect = vi.fn(async (_: string, paths: string[]) =>
    paths.includes('/external.f') ? answer : { requires_filelist: '/external.f' },
  )
  await expect(inspectFrontendInputs(root, inspect, async () => false)).rejects.toThrow(
    /declined/,
  )
  expect(await inspectFrontendInputs(root, inspect, async () => true)).toEqual(answer)
  for (const bad of [
    { root: '/' },
    { ports: [{ name: 'a', direction: 'unknown', width: 1 }] },
    { ports: [{ name: 'a', direction: 'input', width: 0 }] },
    { port_error: 1 },
    { runs: ['../x'] },
    { files: [{ role: 'unknown' }] },
  ]) {
    await expect(
      inspectFrontendInputs(
        root,
        async () => ({ ...answer, ...bad }),
        async () => true,
      ),
    ).rejects.toThrow(/Invalid/)
  }
})

it('limits the disk browser and requires explicit external input selection', async () => {
  const { FrontendSourceAccess } = await import('./frontendSourceAccess')
  const dir = await mkdtemp(join(tmpdir(), 'frontend-access-'))
  try {
    const root = join(dir, 'project')
    const external = join(dir, 'other.sv')
    await mkdir(root)
    await mkdir(join(root, 'runs'))
    await mkdir(join(root, '.ecc-fe'))
    await mkdir(join(root, 'rtl'))
    await writeFile(external, 'module other;endmodule')
    await symlink(dir, join(root, 'escape'))
    const access = new FrontendSourceAccess({
      ...report(root),
      selection: { revision: 'a', paths: [] },
    })
    expect((await access.list(root)).map((entry) => entry.name)).toEqual(['rtl'])
    await expect(access.list(dir)).rejects.toThrow(/inside/)
    await expect(access.list(join(root, 'escape'))).rejects.toThrow(/inside/)
    const change = { root, revision: 'a', create: {}, paths: [external] }
    const approve = vi.fn(async () => false)
    await expect(access.validate(change, approve)).rejects.toThrow(/Add files/)
    await access.pick([external])
    await access.validate(change, approve)
    expect(approve).not.toHaveBeenCalled()
    await expect(
      access.validate({ ...change, create: { '../bad.sv': '' } }, approve),
    ).rejects.toThrow(/filename/)
    await expect(
      inspectFrontendInputs(
        root,
        async () => ({
          ...report(root),
          selection: { revision: 'a', paths: ['../bad'] },
        }),
        approve,
      ),
    ).rejects.toThrow(/Invalid/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('shows only registered links and requests one read grant including detached files', async () => {
  const { FrontendSourceAccess } = await import('./frontendSourceAccess')
  const dir = await mkdtemp(join(tmpdir(), 'frontend-links-'))
  try {
    const root = join(dir, 'project'),
      rtl = join(root, 'rtl'),
      top = join(dir, 'top.sv'),
      other = join(dir, 'other.v')
    await mkdir(rtl, { recursive: true })
    await writeFile(top, 'module top; endmodule')
    await writeFile(other, 'module other; endmodule')
    await symlink(top, join(rtl, 'top.sv'))
    await symlink(other, join(rtl, 'foreign.v'))
    const selection = {
      revision: 'a',
      paths: [top, other],
      links: { [top]: 'rtl/top.sv', [other]: 'rtl/other.v' },
    }
    const access = new FrontendSourceAccess({ ...report(root), selection })
    expect(await access.list(rtl)).toEqual([
      { name: 'top.sv', path: join(rtl, 'top.sv'), target: top, directory: false },
    ])
    const change = { root, revision: 'a', paths: [top], create: {} }
    const approve = vi.fn(async () => false)
    await expect(access.validate(change, approve)).rejects.toThrow(/read access/i)
    expect(approve).toHaveBeenCalledExactlyOnceWith([other, top])
    await rm(join(rtl, 'top.sv'))
    await symlink(other, join(rtl, 'top.sv'))
    await expect(access.list(rtl)).rejects.toThrow(/link changed/)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('separates shared live sources and registered workspace previews', async () => {
  const { FrontendSourceAccess } = await import('./frontendSourceAccess')
  const { artifactPath, readArtifact, listArtifacts, validateRtlProject } =
    await import('./frontendArtifacts')
  const project = await mkdtemp(join(tmpdir(), 'shared RTL '))
  try {
    const root = join(project, 'ws_0001')
    const pinned = join(project, '100MHz')
    const rtl = join(project, 'rtl')
    const file = join(rtl, 'top.sv')
    const snapshot = join(pinned, 'origin/rtl')
    const copy = join(snapshot, 'top.sv')
    await mkdir(snapshot, { recursive: true })
    await mkdir(root)
    await mkdir(rtl)
    await writeFile(file, 'working')
    await writeFile(copy, 'pinned')
    await symlink(file, join(snapshot, 'redirect.sv'))
    const inputs: FrontendInputs = {
      ...report(root),
      layout: 'workspace',
      sourceRoot: project,
      project: {
        root: project,
        name: 'demo',
        workspaces: [
          { root, name: 'ws_0001', revision: '', status: 'unrun' },
          { root: pinned, name: '100MHz', revision: 'a'.repeat(40), status: 'unrun' },
        ],
        history: [],
        changes: [],
      },
    }
    const access = new FrontendSourceAccess(inputs)
    expect(validateRtlProject(root, inputs.project!)).toBe(inputs.project)
    expect((await access.list(project)).map((item) => item.name)).toEqual(['rtl'])
    await expect(access.list(pinned)).rejects.toThrow('Select a folder')
    expect(await artifactPath(inputs, project, true)).toBe(project)
    await expect(listArtifacts(inputs, project)).rejects.toThrow('registered workspace')
    expect((await listArtifacts(inputs, snapshot)).map((item) => item.name)).toEqual([
      'top.sv',
    ])
    expect(await readArtifact(inputs, copy)).toBe('pinned')
    await expect(readArtifact(inputs, file)).rejects.toThrow('registered workspace')
    await expect(readArtifact(inputs, join(snapshot, 'redirect.sv'))).rejects.toThrow(
      'registered workspace',
    )
    await expect(readArtifact(inputs, pinned + '/../rtl/top.sv')).rejects.toThrow(
      'registered workspace',
    )
    expect(() => validateRtlProject(root, { ...inputs.project!, root: pinned })).toThrow(
      'Invalid workspace',
    )
  } finally {
    await rm(project, { recursive: true, force: true })
  }
})

it('requires approval for a shared original and rejects replacement during the prompt', async () => {
  const { saveSharedRtl } = await import('./frontendSourceAccess')
  const root = await mkdtemp(join(tmpdir(), 'shared-save-'))
  try {
    const sourceRoot = join(root, 'chip')
    await mkdir(join(sourceRoot, 'rtl'), { recursive: true })
    const path = join(root, 'top.sv')
    const link = join(sourceRoot, 'rtl/top.sv')
    await writeFile(path, 'first')
    await symlink(path, link)
    const inputs: FrontendInputs = {
      ...report(join(sourceRoot, 'ws')),
      layout: 'workspace',
      sourceRoot,
      project: {
        root: sourceRoot,
        name: 'chip',
        workspaces: [],
        history: [],
        changes: [],
      },
      selection: { revision: 'first', paths: [path], links: { [path]: 'rtl/top.sv' } },
    }
    const { readFile, readlink } = await import('node:fs/promises')
    await expect(
      saveSharedRtl(inputs, path, 'unsafe', async () => {
        throw new Error('cancel')
      }),
    ).rejects.toThrow('cancel')
    expect(await readFile(path, 'utf8')).toBe('first')
    await expect(
      saveSharedRtl(inputs, path, 'unsafe', () => writeFile(path, 'concurrent')),
    ).rejects.toThrow('changed')
    await saveSharedRtl(inputs, path, 'approved', async () => {})
    expect(await readlink(link)).toBe(path)
    expect(await readFile(link, 'utf8')).toBe('approved')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
