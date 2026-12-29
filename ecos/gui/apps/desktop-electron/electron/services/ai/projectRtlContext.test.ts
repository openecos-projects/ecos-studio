import { writeStudioManifest } from './studioProjectFixture'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { sha256 } from '../rtlPatch'
import {
  buildUnifiedFileDiff,
  loadProjectPromptSources,
  loadProjectRtlContext,
  previewDraftAgainstProject,
  readProjectRtlFileOptional,
} from './projectRtlContext'

let root: string
const put = (path: string, content: string | Buffer) =>
  writeFile(join(root, path), content)
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'rtl-context-'))
  await writeStudioManifest(root)
  await mkdir(join(root, 'rtl'))
  await put('rtl/a.v', 'module a; endmodule\n')
})
afterEach(() => rm(root, { force: true, recursive: true }))

it('discovers configured filelists, manifest sources, headers and benches while excluding workspace outputs', async () => {
  await put(
    'ecc.toml',
    '[design]\ntop="chip"\nclock_port="clk"\nrtl=["rtl/list.f"]\n[flow]\nno_clock=false',
  )
  await put('rtl/list.f', '../chip.sv\n# comment\n../outside.f\nlist.f')
  await put('chip.sv', 'module chip; endmodule')
  await put('extra.v', 'module extra; endmodule')
  await put('rtl/tb_chip.v', 'module test; endmodule')
  await mkdir(join(root, 'src'))
  await put('src/defs.svh', '// header')
  await mkdir(join(root, 'rtl/run'))
  await put('rtl/run/out.v', 'secret')
  await put(
    'project.json',
    JSON.stringify({
      schema_version: 1,
      project_id: 'foo',
      name: 'foo',
      design_name: 'foo',
      root_path: root,
      base_design: { rtl_list: ['extra.v'] },
      objectives: {},
      workspaces: [{ workspace_id: 'run', workspace_path: 'rtl/run' }],
    }),
  )
  const context = await loadProjectRtlContext(root)
  expect(context).toMatchObject({
    topModule: 'chip',
    clockPort: 'clk',
    noClock: false,
    hasEccToml: true,
  })
  expect(context.files.map((f) => f.path).sort()).toEqual([
    'chip.sv',
    'extra.v',
    'rtl/a.v',
    'rtl/tb_chip.v',
    'src/defs.svh',
  ])
  expect(context.files[0]).toMatchObject({ inEccToml: true, testbench: false })
  expect(context.files.find((f) => f.path === 'rtl/tb_chip.v')?.testbench).toBe(true)
  expect((await loadProjectPromptSources(root))[0].path).toBe('chip.sv')
  await expect(loadProjectPromptSources(root, ['rtl/run/out.v'])).rejects.toThrow(
    /workspace/,
  )
  await expect(
    previewDraftAgainstProject({
      projectRoot: root,
      files: [{ path: 'rtl/run/out.v', content: 'a' }],
    }),
  ).rejects.toThrow(/workspace/)
})
it.each([
  '../other.v',
  '/etc/passwd',
  'rtl/../outside.v',
  'config/db.v',
  'missing.v',
  'C:\\secret.v',
  'rtl\\a.v',
  'x.txt',
])('rejects unsafe or missing prompt target %s', async (path) => {
  await expect(loadProjectPromptSources(root, [path])).rejects.toThrow(
    /path|unsupported|missing/i,
  )
})
it('rejects symbolic files and directories, NUL, non-UTF8 and oversized inputs', async () => {
  await symlink(root, join(root, 'alias'))
  await symlink('a.v', join(root, 'rtl/link.v'))
  await symlink('rtl/a.v', join(root, 'ecc.toml'))
  await expect(loadProjectRtlContext(root)).rejects.toThrow(/regular/i)
  for (const path of ['alias/rtl/a.v', 'rtl/link.v'])
    await expect(readProjectRtlFileOptional(root, path)).rejects.toThrow(
      /regular|ENOTDIR|ELOOP|symlink/i,
    )
  for (const content of ['\0', Buffer.of(255), 'x'.repeat(128 * 1024 + 1)]) {
    await put('bad.v', content)
    await expect(loadProjectPromptSources(root, ['bad.v'])).rejects.toThrow(
      /text|size limit/i,
    )
  }
})
it('bounds UTF-8 prompt bytes fairly and distinguishes empty from absent selection', async () => {
  const paths = Array.from({ length: 7 }, (_, i) => 'rtl/' + i + '.sv')
  for (const path of paths) await put(path, '测试'.repeat(5000))
  await expect(loadProjectPromptSources(root, paths)).rejects.toThrow(/six distinct/i)
  expect(await loadProjectPromptSources(root, [])).toEqual([])
  const sources = await loadProjectPromptSources(root, paths.slice(0, 6))
  expect(sources.every((f) => f.content.length > 1500 && !f.content.includes('�'))).toBe(
    true,
  )
  expect(Buffer.byteLength(sources.map((f) => f.content).join(''))).toBeLessThanOrEqual(
    32768,
  )
})
it('skips dynamic declarations during read-only discovery and keeps static sources', async () => {
  await put('ecc.toml', '[design]\nrtl=["$RTL_LIST","~/missing.f","rtl/list.f"]')
  await put('rtl/list.f', '$NESTED_LIST\na.v')
  const context = await loadProjectRtlContext(root)
  expect(context.files).toMatchObject([{ path: 'rtl/a.v', inEccToml: true }])
})

it('previews sim_ctrl by content alongside a designated bench and an unlabeled harness', async () => {
  await put('ecc.toml', '[design]\nrtl=[]')
  const preview = await previewDraftAgainstProject({
    projectRoot: root,
    testbenchPath: 'tb/tb_chip.v',
    syncProjectConfig: { topModule: 'sim_ctrl' },
    files: [
      {
        path: 'rtl/sim_ctrl.v',
        content:
          'module sim_ctrl(input clk, output reg en); always @(posedge clk) en <= ~en; endmodule',
      },
      { path: 'tb/tb_chip.v', content: 'module tb_chip; initial $finish; endmodule' },
      {
        path: 'verify_extra.sv',
        content: 'module verify_extra; initial $finish; endmodule',
      },
    ],
  })
  expect(preview.filePreviews).toMatchObject([
    { path: 'rtl/sim_ctrl.v', kind: 'rtl' },
    { path: 'tb/tb_chip.v', kind: 'testbench' },
    { path: 'verify_extra.sv', kind: 'testbench' },
  ])
  expect(preview.eccTomlPreview).toMatchObject({
    addedRtlFiles: ['rtl/sim_ctrl.v'],
    nextRtlFiles: ['rtl/sim_ctrl.v'],
  })
})

it('previews exact hashes, line counts and unified hunks for all three states', async () => {
  await put('rtl/b.v', 'first\nold\nlast\n')
  const input = {
    projectRoot: root,
    files: [
      { path: 'rtl/a.v', content: 'module a; endmodule\n' },
      { path: 'rtl/b.v', content: 'first\nnew\nlast\n' },
      { path: 'tb/test.v', content: 'module test; initial $finish; endmodule\n' },
    ],
  }
  expect((await previewDraftAgainstProject(input)).filePreviews).toMatchObject([
    { status: 'unchanged', addedLines: 0, removedLines: 0, unifiedDiff: '' },
    {
      status: 'overwrite',
      baseSha256: sha256('first\nold\nlast\n'),
      addedLines: 1,
      removedLines: 1,
      unifiedDiff: expect.stringContaining('-old\n+new'),
    },
    {
      status: 'create',
      baseSha256: null,
      kind: 'testbench',
      addedLines: 1,
      unifiedDiff: expect.stringContaining('--- /dev/null\n+++ b/tb/test.v'),
    },
  ])
  expect(buildUnifiedFileDiff('a.v', null, 'line\n'.repeat(1000)).addedLines).toBe(1000)
})

it('hides external absolute and parent-relative declarations from context and preview', async () => {
  const paths = [
    '/vendor/secret/a.v',
    '../other/b.v',
    'C:\\private\\c.v',
    join(root, 'rtl/a.v'),
  ]
  await put('ecc.toml', '[design]\ntop="top"\nrtl=' + JSON.stringify(paths))
  const shown = ['<external>/a.v', '<external>/b.v', '<external>/c.v', 'rtl/a.v']
  expect((await loadProjectRtlContext(root)).rtlFiles).toEqual(shown)
  const preview = await previewDraftAgainstProject({
    projectRoot: root,
    files: [{ path: 'extra.v', content: 'module top; endmodule' }],
  })
  expect(preview.eccTomlPreview).toMatchObject({
    currentRtlFiles: shown,
    nextRtlFiles: [...shown, 'extra.v'],
  })
})

it('requires a regular valid manifest that does not designate its own root as a workspace', async () => {
  await writeStudioManifest(root, [root])
  await expect(loadProjectRtlContext(root)).rejects.toThrow(/workspace/i)
  await put('project.json', '{}')
  await expect(loadProjectRtlContext(root)).rejects.toThrow(/invalid/)
  await rm(join(root, 'project.json'))
  await expect(loadProjectPromptSources(root, [])).rejects.toThrow(/project.json/)
  await symlink('rtl/a.v', join(root, 'project.json'))
  await expect(loadProjectRtlContext(root)).rejects.toThrow(/regular/)
})

it('excludes both the workspace alias and its ordinary destination, even with a nested manifest', async () => {
  const output = join(root, 'rtl/run')
  await mkdir(output)
  await writeStudioManifest(output)
  await symlink('rtl/run', join(root, 'alias'))
  await writeStudioManifest(root, ['alias'])
  await put('rtl/run/out.v', 'secret')
  await put('ecc.toml', '[design]\nrtl=["rtl/run/out.v"]')
  expect((await loadProjectRtlContext(root)).files.map((f) => f.path)).toEqual([
    'rtl/a.v',
  ])
  await expect(loadProjectRtlContext(output)).rejects.toThrow(
    'Workspace outputs cannot be project roots',
  )
  for (const path of ['alias/out.v', 'rtl/run/out.v']) {
    await expect(loadProjectPromptSources(root, [path])).rejects.toThrow(
      /workspace outputs/,
    )
    await expect(
      previewDraftAgainstProject({
        projectRoot: root,
        files: [{ path, content: 'new' }],
      }),
    ).rejects.toThrow(/workspace outputs/)
  }
})

it('validates the raw root_path before projecting it for presentation', async () => {
  for (const root_path of [undefined, '', '   ', join(root, 'rtl')]) {
    await writeStudioManifest(root, [], { root_path })
    await expect(loadProjectRtlContext(root)).rejects.toThrow(/invalid/)
  }
  await symlink(root, join(root, 'alias'))
  await writeStudioManifest(root, [], { root_path: join(root, 'alias') })
  expect((await loadProjectRtlContext(root)).projectRoot).toBe(root)
})
