import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  utimes,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, parse } from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished } from 'vitest'
import { BUILTIN_DESIGN_TEMPLATES } from '@ecos-studio/shared'
import { StudioSourcesService } from './studioSourcesService'
import { workspaceSourceDiff } from './studioSourcesDiff'

describe('StudioSourcesService', () => {
  const service = new StudioSourcesService()
  let base: string
  let root: string

  beforeEach(async () => {
    base = await realpath(await mkdtemp(join(tmpdir(), 'ecos-studio-sources-')))
    onTestFinished(() => rm(base, { recursive: true, force: true }))
    root = join(base, 'project')
    await mkdir(root)
  })

  async function fixture(path: string, content: string | Buffer) {
    const file = join(root, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
    return file
  }

  it.each(BUILTIN_DESIGN_TEMPLATES)(
    'scaffolds $id before a project manifest exists',
    async (template) => {
      const result = await new StudioSourcesService(true).scaffoldTemplate(
        root,
        template.id,
      )
      const [rtl, sdc] = template.files.map(({ relativePath }) =>
        join(root, relativePath),
      )
      expect(result).toEqual({
        targetDir: root,
        templateId: template.id,
        projectName: template.id,
        topModule: template.topModule,
        frequencyMhz: template.frequencyMhz,
        rtlFiles: [rtl],
        sdcFile: sdc,
        writtenFiles: [rtl, sdc],
      })
      for (const { relativePath, content } of template.files) {
        expect(await readFile(join(root, relativePath), 'utf8')).toBe(content)
      }
    },
  )

  it('rejects unknown templates and invalid target directories', async () => {
    await expect(service.scaffoldTemplate(root, 'custom')).rejects.toThrow(
      'Unknown built-in design template',
    )
    await expect(service.scaffoldTemplate('relative', 'gcd')).rejects.toThrow('absolute')
    await expect(service.scaffoldTemplate(parse(root).root, 'gcd')).rejects.toThrow(
      'Expected a project directory',
    )
    await expect(service.scaffoldTemplate(join(base, 'missing'), 'gcd')).rejects.toThrow(
      'ENOENT',
    )
    expect(await readdir(root)).toEqual([])
  })

  it('preflights the last file before creating any template files', async () => {
    const existing = await fixture('constraints/design.sdc', 'user timing constraints')
    await expect(service.scaffoldTemplate(root, 'gcd')).rejects.toThrow(
      'Template file already exists: constraints/design.sdc',
    )
    expect(await readFile(existing, 'utf8')).toBe('user timing constraints')
    expect(await readdir(root)).toEqual(['constraints'])
  })

  it.skipIf(process.platform === 'win32')(
    'rejects directory and dangling file symlinks before writing',
    async () => {
      const outside = join(base, 'outside')
      await mkdir(outside)
      await symlink(root, join(base, 'alias'))
      await expect(service.scaffoldTemplate(join(base, 'alias'), 'gcd')).rejects.toThrow(
        'Symlink',
      )

      await symlink(outside, join(root, 'constraints'))
      await expect(service.scaffoldTemplate(root, 'gcd')).rejects.toThrow('Symlink')
      expect(await readdir(root)).toEqual(['constraints'])
      expect(await readdir(outside)).toEqual([])
      const input = join(base, 'dangling')
      await mkdir(join(outside, 'constraints'))
      await symlink(input, join(outside, 'constraints', 'design.sdc'))
      await expect(service.scaffoldTemplate(outside, 'gcd')).rejects.toThrow('Symlink')
      expect(await readdir(outside)).toEqual(['constraints'])
      await expect(lstat(input)).rejects.toThrow('ENOENT')
    },
  )

  it('leaves only the winning set of files when templates race for the same directory', async () => {
    const results = await Promise.allSettled([
      service.scaffoldTemplate(root, 'gcd'),
      service.scaffoldTemplate(root, 'uart_tx'),
    ])
    const winners = results.filter((result) => result.status === 'fulfilled')
    expect(winners).toHaveLength(1)
    expect(await readdir(join(root, 'rtl'))).toEqual([
      `${winners[0]!.value.templateId}.v`,
    ])
    expect(await readdir(join(root, 'constraints'))).toEqual(['design.sdc'])
  })

  it('lists and classifies sources while excluding dependencies and workspace outputs', async () => {
    for (const path of [
      'blocks/top.sv',
      'blocks/header.vh',
      'constraints/chip.SDC',
      'project.toml',
      'README.md',
      'misc',
      '.manifest.lock',
      'ws_base.lock',
      'blocks/dependency.LOCK',
      '.git/file.v',
      '.ecos/file.sv',
      'node_modules/file.sv',
      'build/file.sv',
      'dist/file.sv',
      'target/file.sv',
      'old/home/output.v',
      'old/workspace.yaml',
      'flow/flow.json',
      'flow/output.sdc',
      'nested/demo/runs/a',
      'nested/demo/result.v',
      'ws_02/config/settings.json',
      'ws_02/placed.v',
    ])
      await fixture(path, 'hello')
    const result = await service.listFiles(root)
    expect(result.truncated).toBe(false)
    expect(
      result.files.map(({ relativePath, category }) => [relativePath, category]),
    ).toEqual([
      ['blocks/header.vh', 'rtl'],
      ['blocks/top.sv', 'rtl'],
      ['constraints/chip.SDC', 'constraints'],
      ['misc', 'other'],
      ['project.toml', 'config'],
      ['README.md', 'doc'],
    ])
    await expect(service.writeFile(root, 'old/home/output.v', 'changed')).rejects.toThrow(
      'Workspace',
    )
  })

  it('excludes registered workspace paths even before their output markers exist', async () => {
    const workspace = join(root, 'baseline')
    const manifest = JSON.stringify({
      project_id: 'demo',
      workspaces: [{ workspace_path: workspace }],
    })
    await fixture('project.json', manifest)
    await fixture('rtl/top.v', 'current')
    await fixture('baseline/rtl/top.v', 'snapshot')
    expect(
      (await service.listFiles(root)).files.map(({ relativePath }) => relativePath),
    ).toEqual(['project.json', 'rtl/top.v'])
    await expect(service.readFile(root, 'baseline/rtl/top.v')).rejects.toThrow(
      'Workspace outputs',
    )
    await expect(service.diffWorkspace(root, workspace)).resolves.toMatchObject({
      files: [{ relativePath: 'rtl/top.v', status: 'modified' }],
    })
  })

  function logRequest(stepName = 'STA', workspacePath = join(root, 'baseline')) {
    return { projectRoot: root, workspacePath, stepName }
  }

  it('reads the baseline flow step directory and canonical log filename', async () => {
    await fixture(
      'baseline/home/flow.json',
      JSON.stringify({ steps: [{ name: 'STA', tool: 'ecc', directory: 'timing_ecc' }] }),
    )
    await fixture('baseline/timing_ecc/log/STA.log', 'WNS -0.12\n')
    await fixture('current/timing_ecc/log/STA.log', 'WNS 0.10\n')
    await expect(service.readWorkspaceStepLog(logRequest('sta'))).resolves.toEqual({
      found: true,
      fileName: 'STA.log',
      content: 'WNS -0.12\n',
      truncated: false,
    })
  })

  it('reads a frontend text log from the canonical directory without flow metadata', async () => {
    await fixture('baseline/Prepare_fe/log/log.txt', 'prepared\n')
    await expect(
      service.readWorkspaceStepLog({ ...logRequest('Prepare', 'baseline'), tool: 'fe' }),
    ).resolves.toEqual({
      found: true,
      fileName: 'log.txt',
      content: 'prepared\n',
      truncated: false,
    })
  })

  it('ignores an incomplete final UTF-8 sequence from a live writer', async () => {
    await fixture('baseline/STA/log/STA.log', Buffer.from('ready芯').subarray(0, -1))
    expect(await service.readWorkspaceStepLog(logRequest())).toMatchObject({
      found: true,
      content: 'ready',
    })
  })

  it('returns only a bounded valid UTF-8 tail', async () => {
    const content = '芯'.repeat(100_000) + '\nlast'
    await fixture('baseline/STA/log/STA.log', content)
    const result = await service.readWorkspaceStepLog(logRequest())
    expect(result).toMatchObject({ found: true, truncated: true })
    expect(result.content).not.toContain('�')
    expect(Buffer.byteLength(result.content)).toBeLessThanOrEqual(256 * 1024)
    expect(Buffer.byteLength(result.content)).toBeGreaterThan(256 * 1024 - 4)
    expect(content.endsWith(result.content)).toBe(true)
  })

  it('returns a missing result when no matching log exists', async () => {
    await fixture('baseline/CTS/log/CTS.log', 'unrelated log')
    await expect(service.readWorkspaceStepLog(logRequest())).resolves.toEqual({
      found: false,
      content: '',
      truncated: false,
    })
  })

  it.each(['../STA', 'STA/../../outside', 'STA\\outside', '/STA', 'C:STA', '..'])(
    'rejects unsafe step and tool names (%s)',
    async (name) => {
      await expect(service.readWorkspaceStepLog(logRequest(name))).rejects.toThrow(
        /Invalid (?:workspace step name or tool|project source path)/,
      )
      await expect(
        service.readWorkspaceStepLog({ ...logRequest(), tool: name }),
      ).rejects.toThrow(/Invalid (?:workspace step name or tool|project source path)/)
    },
  )

  it('rejects traversal in a workspace request or persisted step directory', async () => {
    await expect(
      service.readWorkspaceStepLog(logRequest('STA', '../outside')),
    ).rejects.toThrow('Invalid project source path')
    await expect(
      service.readWorkspaceStepLog(logRequest('STA', join(base, 'outside'))),
    ).rejects.toThrow('Workspace must be inside the project root')
    await fixture(
      'baseline/home/flow.json',
      JSON.stringify({
        steps: [{ name: 'STA', tool: 'ecc', directory: '../STA' }],
      }),
    )
    await expect(service.readWorkspaceStepLog(logRequest())).rejects.toThrow(
      'step directory',
    )
  })

  it.each(['workspace', 'step directory', 'log directory', 'log file'])(
    'rejects a symlink at the %s',
    async (location) => {
      const outside = join(base, 'outside')
      await mkdir(join(outside, 'STA', 'log'), { recursive: true })
      const log = join(outside, 'STA', 'log', 'STA.log')
      await writeFile(log, 'outside')
      const paths = {
        workspace: ['baseline', outside],
        'step directory': ['baseline/STA', join(outside, 'STA')],
        'log directory': ['baseline/STA/log', dirname(log)],
        'log file': ['baseline/STA/log/STA.log', log],
      }
      const [relative, target] = paths[location as keyof typeof paths]!
      const link = join(root, relative!)
      await mkdir(dirname(link), { recursive: true })
      await symlink(target!, link, location === 'log file' ? 'file' : 'dir')
      await expect(service.readWorkspaceStepLog(logRequest())).rejects.toThrow(
        /ENOTDIR|ELOOP|Symlink|regular workspace step log/,
      )
    },
  )

  it('bounds the list and directory depth', async () => {
    await Promise.all(
      Array.from({ length: 501 }, (_, index) => writeFile(join(root, `${index}.v`), '')),
    )
    const files = await service.listFiles(root)
    expect(files.files).toHaveLength(500)
    expect(files.truncated).toBe(true)
    await Promise.all(files.files.map((file) => rm(join(root, file.name))))
    await fixture(`${'dir/'.repeat(25)}deep.v`, '')
    const bounded = await service.listFiles(root)
    expect(bounded.truncated).toBe(true)
    expect(bounded.files.map((file) => file.name)).not.toContain('deep.v')
  })

  it('rejects traversal, absolute file paths, NULs, and out-of-root workspaces', async () => {
    const outside = join(base, 'outside.v')
    await writeFile(outside, 'outside')
    for (const path of [
      '../outside.v',
      'a/../top.v',
      '..\\outside.v',
      outside,
      'C:/outside.v',
      'bad\0.v',
    ]) {
      await expect(service.readFile(root, path)).rejects.toThrow('path')
      await expect(service.writeFile(root, path, 'changed')).rejects.toThrow('path')
    }
    await expect(service.listFiles(join(root, 'nested') + '/..')).rejects.toThrow('path')
    await expect(service.searchFiles(root + '\0', 'test')).rejects.toThrow('path')
    await expect(service.diffWorkspace(root, base)).rejects.toThrow('inside')
    expect(await readFile(outside, 'utf8')).toBe('outside')
  })

  it.skipIf(process.platform === 'win32')(
    'skips linked files and refuses linked parents and snapshots',
    async () => {
      const external = join(base, 'external')
      await mkdir(external)
      const secret = join(external, 'secret.v')
      await writeFile(secret, 'external token')
      await fixture('secret.v', 'project token')
      await symlink(secret, join(root, 'linked.v'))
      await symlink(external, join(root, 'linked'))
      expect((await service.listFiles(root)).files.map((file) => file.name)).toEqual([
        'secret.v',
      ])
      expect((await service.searchFiles(root, 'external')).hits).toEqual([])
      for (const path of ['linked.v', 'linked/secret.v']) {
        await expect(service.readFile(root, path)).rejects.toThrow(
          /regular project source file|ENOTDIR|Symlink/,
        )
        await expect(service.writeFile(root, path, 'modified')).rejects.toThrow(
          /regular project source file|ENOTDIR|Symlink/,
        )
      }
      await expect(service.diffWorkspace(root, 'linked')).rejects.toThrow(
        /ENOTDIR|Symlink/,
      )
      await fixture('workspace/inputs/local.v', 'local')
      await symlink(secret, join(root, 'workspace/secret.v'))
      await expect(service.diffWorkspace(root, 'workspace')).rejects.toThrow(
        'Symlink in workspace source snapshot',
      )
      expect(await readFile(secret, 'utf8')).toBe('external token')
    },
  )

  it('replaces a source atomically and preserves its permissions', async () => {
    const path = await fixture('rtl/top.v', 'module top; endmodule\n')
    await chmod(path, 0o640)
    const initial = await lstat(path)
    const content = 'module top; // 时钟\nendmodule\n'
    const saved = await service.writeFile(root, 'rtl/top.v', content)
    expect(saved).toMatchObject({
      relativePath: 'rtl/top.v',
      sizeBytes: Buffer.byteLength(content),
    })
    expect(await service.readFile(root, 'rtl/top.v')).toEqual({
      ...saved,
      content,
      readonly: false,
    })
    const updated = await lstat(path)
    expect(updated.ino).not.toBe(initial.ino)
    expect(updated.mode & 0o777).toBe(initial.mode & 0o777)
    expect(await readdir(dirname(path))).toEqual(['top.v'])
  })

  it('rejects a stale modification time without replacing the file', async () => {
    const relativePath = 'constraints/design.sdc'
    const path = await fixture(relativePath, 'create_clock -period 10\n')
    const loaded = await service.readFile(root, relativePath)
    const externalEdit = 'create_clock -period 12\n'
    await writeFile(path, externalEdit)
    const later = new Date(loaded.mtimeMs + 5_000)
    await utimes(path, later, later)
    await expect(
      service.writeFile(root, relativePath, 'create_clock -period 8\n', loaded.mtimeMs),
    ).rejects.toThrow('File changed on disk since it was loaded')
    expect(await readFile(path, 'utf8')).toBe(externalEdit)
    expect(await readdir(dirname(path))).toEqual(['design.sdc'])

    const refreshed = await service.readFile(root, relativePath)
    await expect(
      service.writeFile(root, relativePath, loaded.content, refreshed.mtimeMs),
    ).resolves.toMatchObject({ relativePath })
    expect(await readFile(path, 'utf8')).toBe(loaded.content)
  })

  it('protects manifests, rejects binary and oversized text, and writes only existing files', async () => {
    await fixture('project.yaml', 'project: demo')
    await fixture('project.json', '{"project_id":"demo","workspaces":[]}')
    await fixture('large.v', 'a'.repeat(2 * 1024 * 1024 + 1))
    await fixture('binary.v', Buffer.from([0, 0xff]))
    await fixture('encoding.v', Buffer.from([0xff]))
    await expect(service.readFile(root, 'project.yaml')).resolves.toMatchObject({
      readonly: true,
    })
    for (const name of ['project.yaml', 'project.json'])
      await expect(service.writeFile(root, name, '{}')).rejects.toThrow('read-only')
    await expect(service.readFile(root, 'large.v')).rejects.toThrow('size limit')
    for (const name of ['binary.v', 'encoding.v'])
      await expect(service.readFile(root, name)).rejects.toThrow('text')
    await expect(service.writeFile(root, 'new.v', '')).rejects.toThrow('ENOENT')
    await expect(service.writeFile(root, 'project.toml', '\0')).rejects.toThrow('UTF-8')
  })

  it('searches literal text across files with one-based locations and bounded hits', async () => {
    await fixture('rtl/top.v', '// Timing [CLK]\n[clk] [Clk]')
    await fixture('design.sdc', 'set value [clk]')
    await fixture('big.v', '[CLK]'.repeat(110_000))
    const result = await service.searchFiles(root, '[clk]')
    expect(result.truncated).toBe(true)
    expect(
      result.hits.map(({ relativePath, line, column }) => [relativePath, line, column]),
    ).toEqual([
      ['design.sdc', 1, 11],
      ['rtl/top.v', 1, 11],
      ['rtl/top.v', 2, 1],
      ['rtl/top.v', 2, 7],
    ])
    await fixture('many.sv', 'pattern '.repeat(201))
    const limited = await service.searchFiles(root, 'pattern')
    expect(limited.hits).toHaveLength(200)
    expect(limited.truncated).toBe(true)
  })

  it('compares common workspace snapshots, with project-relative aliases and context', async () => {
    await fixture('rtl/top.sv', 'module top;\nwire updated;\nendmodule\n')
    await fixture(
      'workspace/inputs/rtl/top.sv',
      'module top;\nwire original;\nendmodule\n',
    )
    await fixture('workspace/workspace.yaml', 'metadata')
    await fixture('workspace/src/gone.sv', 'module gone; endmodule\n')
    await fixture('workspace/design.sdc', 'create_clock -period 5\n')
    await fixture('design.sdc', 'create_clock -period 5\n')
    await fixture('scripts/constraints.tcl', 'clock updated\n')
    await fixture('workspace/scripts/constraints.tcl', 'clock original\n')
    await fixture('new.sdc', 'create_clock -period 8\n')
    await fixture('workspace/runs/generated.sv', 'generated')
    const result = await service.diffWorkspace(root, join(root, 'workspace'))
    expect(result).toMatchObject({
      projectRoot: root,
      workspacePath: join(root, 'workspace'),
      hasChanges: true,
    })
    expect(
      result.files.map(({ relativePath, status }) => [relativePath, status]),
    ).toEqual([
      ['design.sdc', 'unchanged'],
      ['new.sdc', 'added'],
      ['rtl/top.sv', 'modified'],
      ['scripts/constraints.tcl', 'modified'],
      ['src/gone.sv', 'removed'],
    ])
    expect(result.files[2]).toMatchObject({ projectLines: 3, workspaceLines: 3 })
    expect(result.files[2]?.unifiedDiff).toContain(
      '@@ -1,3 +1,3 @@\n module top;\n-wire original;\n+wire updated;\n endmodule\n',
    )
    expect(result.files[4]?.unifiedDiff).toContain('+++ /dev/null\n@@ -1 +0,0 @@')
  })

  it('reports a missing snapshot and recognizes an in-sync workspace', async () => {
    await fixture('ws_alpha/workspace.yaml', 'metadata')
    await expect(service.diffWorkspace(root, 'ws_alpha')).rejects.toThrow(
      'No workspace source snapshots',
    )
    await fixture('rtl/top.v', 'module top; endmodule')
    await fixture('ws_alpha/rtl/top.v', 'module top; endmodule')
    const result = await service.diffWorkspace(root, 'ws_alpha')
    expect(result.hasChanges).toBe(false)
    expect(result.files[0]).toMatchObject({ status: 'unchanged', unifiedDiff: '' })
  })

  it('renders separate hunks and recognizes missing final newlines', () => {
    const context = Array.from({ length: 12 }, (_, index) => `line ${index}\n`).join('')
    const diff = workspaceSourceDiff(
      'test.v',
      `old\n${context}end`,
      `new\n${context}end\n`,
    )
    expect(diff.unifiedDiff).toContain('@@ -1,4 +1,4 @@')
    expect(diff.unifiedDiff).toContain('@@ -11,4 +11,4 @@')
    expect(diff.unifiedDiff).toContain('-end\n\\ No newline at end of file\n+end\n')
  })
})
