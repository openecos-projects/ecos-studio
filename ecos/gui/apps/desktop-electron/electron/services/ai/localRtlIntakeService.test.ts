import { EccCliRuntimeService } from '../eccCli/runtimeService'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliProcess } from '../eccCli/cliProcess'
import { readProjectManifest } from '../eccCli/persistedState'
import { offlineTemplate } from './rtlTemplates'
import {
  createProjectFromIntake,
  createWorkspaceFromIntake,
  createDraftProject,
  discoverLocalRtlFiles,
  inspectLocalRtl,
  resolveProjectRtlSources,
} from './localRtlIntakeService'

let root: string, src: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'intake-'))
  src = join(root, 'src')
  await mkdir(src)
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})
it('discovers supported inputs and ignores build and dependency folders', async () => {
  for (const dir of ['build', '.git', 'node_modules', 'nested']) {
    await mkdir(join(src, dir))
    await writeFile(join(src, dir, 'foo.sv'), '')
  }
  for (const ext of ['f', 'v', 'vh', 'svh', 'sdc', 'txt'])
    await writeFile(join(src, 'test.' + ext), '')
  const files = await discoverLocalRtlFiles([src])
  expect(files.map((f) => f.relativePath).sort()).toEqual([
    'nested/foo.sv',
    'test.f',
    'test.sdc',
    'test.svh',
    'test.v',
    'test.vh',
  ])
})
it('rejects escaping symlinks and traversal', async () => {
  await symlink(root, join(src, 'outside'))
  await expect(discoverLocalRtlFiles([src])).rejects.toThrow(/Symlink/)
  await expect(discoverLocalRtlFiles([src + '/../'])).rejects.toThrow(
    /Invalid RTL source path/,
  )
})
it('bounds source size and recursion depth', async () => {
  await writeFile(join(src, 'large.v'), ' '.repeat(1024 * 1024 + 1))
  await expect(discoverLocalRtlFiles([src])).rejects.toThrow(/limit/)
  await mkdir(join(root, 'deep', ...Array(17).fill('d')), { recursive: true })
  await expect(discoverLocalRtlFiles([join(root, 'deep')])).rejects.toThrow(/limit/)
})
it('filters testbenches, ranks uninstantiated modules and scans all warning classes', async () => {
  await writeFile(
    join(src, 'a.v'),
    `module child; endmodule
 module chip(input clk, rst_n, input a,b,output reg y);
 child sub();
 real r;
 always @* if(a) y=b/a;
 always @(posedge clk) y<=b;
 endmodule`,
  )
  for (const name of ['tb_chip', 'chip_tb', 'bench'])
    await writeFile(
      join(src, name + '.sv'),
      'module ' +
        name +
        '; ' +
        (name === 'bench' ? 'initial $finish;' : '') +
        ' endmodule',
    )
  const result = await inspectLocalRtl({ sourcePaths: [src], runVerification: false })
  expect(result).toMatchObject({
    topCandidates: ['chip'],
    clockCandidates: ['clk'],
    resetCandidates: ['rst_n'],
    noClockRecommended: false,
  })
  expect(result.files.filter((f) => f.testbench)).toHaveLength(3)
  expect(result.designability).toHaveLength(4)
  expect(result.fastcheck).toBeUndefined()
})
it('recognizes all five MPC66 ports and checks widths', async () => {
  const file = join(src, 'top.v')
  const rtl = offlineTemplate('mpc66_pwm_breather').files[0].content
  await writeFile(file, rtl)
  const inspect = () => inspectLocalRtl({ sourcePaths: [file], runVerification: false })
  expect(await inspect()).toMatchObject({
    mpc66: true,
    clockCandidates: ['clock'],
    resetCandidates: ['reset'],
  })
  await writeFile(file, rtl.replace('65:0', '64:0'))
  expect((await inspect()).mpc66).toBe(false)
})
it('recommends clockless operation and honestly reports missing linters', async () => {
  await writeFile(
    join(src, 'comb.v'),
    'module comb(input a,output y); assign y=a; endmodule',
  )
  const result = await inspectLocalRtl({ sourcePaths: [src] }, async () => ({
    available: false,
    passed: false,
    fallbackUsed: true,
    engines: [],
    diagnostics: [],
  }))
  expect(result.noClockRecommended).toBe(true)
  expect(result.fastcheck).toEqual({
    available: false,
    executed: false,
    passed: false,
    summary: '未检测到 Slang/Verilator，仅完成基础词法体检',
  })
})
async function counter() {
  const draft = offlineTemplate('sync_counter_8bit')
  await writeFile(join(src, 'counter.v'), draft.files[0].content)
  await writeFile(join(src, 'tb.v'), draft.testbench.content)
  return {
    projectName: 'counter',
    targetDirectory: root,
    sourcePaths: [src],
    topModule: draft.topModule,
    clockPort: 'clk',
    frequencyMhz: 100,
    noClock: false,
    mpcContract: 'generic',
  } as const
}
it.each(['reference', 'copy'] as const)(
  'configures ECC with %s paths, excluding testbench units',
  async (importMode) => {
    const run = vi.fn<
      (
        args: readonly string[],
      ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
    >(async () => ({
      exitCode: 0,
      stdout: '',
      stderr: '',
    }))
    const result = await createProjectFromIntake(
      { ...(await counter()), importMode },
      { run },
    )
    const project = join(root, 'counter')
    expect(result).toEqual({ projectPath: project, workspaceId: 'main' })
    const rtl = importMode === 'copy' ? join(project, 'rtl') : src
    expect(run.mock.calls[1][0]).toContain(
      'design.rtl=' + JSON.stringify([join(rtl, 'counter.v')]),
    )
    expect(run.mock.calls[1][0]).toContain('design.frequency_mhz=100')
    expect(run.mock.calls[2][0].slice(0, 3)).toEqual(['workspace', 'create', 'main'])
    expect(run.mock.calls[2][0].filter((_, i, args) => args[i - 1] === '--set')).toEqual([
      'replay.enabled=true',
      'geometry.clock_tree=true',
      'sta.max_parallel_corners=5',
    ])
    if (importMode === 'reference') expect(await readdir(project)).toEqual([])
    else
      expect(await readFile(join(rtl, 'counter.v'))).toEqual(
        await readFile(join(src, 'counter.v')),
      )
  },
)
it('uses the selected ICS55 technology during project intake', async () => {
  const pdkRoot = join(root, 'pdk')
  const tech = join(pdkRoot, 'techfile/tech/ICsprout55_TYP.tech')
  await mkdir(join(pdkRoot, 'techfile/tech'), { recursive: true })
  await writeFile(tech, '')
  const run = vi
    .fn<EccCliProcess['run']>()
    .mockResolvedValue({ exitCode: 0, stdout: '', stderr: '' })
  await createProjectFromIntake(
    { ...(await counter()), pdkRoot, importMode: 'reference' },
    { run },
  )
  expect(run.mock.calls[2][0]).toContain('emir.technology_file_path=' + tech)
})

it.runIf(process.env.ECOS_REAL_ECC_WRAPPER && process.env.ECOS_REAL_PDK_ROOT)(
  'opens the created manifest using Studio with the real ECC CLI',
  async () => {
    const cli = new EccCliProcess({
      resolveLaunch: () => ({ command: process.env.ECOS_REAL_ECC_WRAPPER! }),
    })
    const result = await createProjectFromIntake(
      {
        ...(await counter()),
        pdkRoot: process.env.ECOS_REAL_PDK_ROOT,
        importMode: 'reference',
      },
      cli,
    )
    const manifest = await readProjectManifest(result.projectPath)
    const params = join(result.projectPath, result.workspaceId, 'home/params.toml')
    expect(parse(await readFile(params, 'utf8')).params).toMatchObject({
      replay: { enabled: true },
      geometry: { clock_tree: true },
      config_overrides: { sta: { max_parallel_corners: 5 } },
    })
    const technology = join(
      process.env.ECOS_REAL_PDK_ROOT!,
      'techfile/tech/ICsprout55_TYP.tech',
    )
    if (
      await stat(technology).then(
        (entry) => entry.isFile(),
        () => false,
      )
    ) {
      const config = join(result.projectPath, result.workspaceId, 'config/emir_ecc.json')
      expect(JSON.parse(await readFile(config, 'utf8')).technology_file_path).toBe(
        technology,
      )
    }
    const runtime = new EccCliRuntimeService({
      resolveLaunch: () => ({ command: process.env.ECOS_REAL_ECC_WRAPPER! }),
    })
    try {
      const session = await runtime.openWorkspace({
        directory: join(result.projectPath, result.workspaceId),
      })
      expect(session.workspaceId).toBe('main')
    } finally {
      await runtime.shutdown()
    }
    expect(manifest.workspaces[0].workspace_id).toBe('main')
    expect(manifest.base_design.rtl_list).toEqual([join(src, 'counter.v')])
  },
  90000,
)

it('blocks unsafe preprocessor includes before starting verification', async () => {
  await writeFile(join(src, 'bad.v'), '\x60include "../secret.vh"\nmodule bad; endmodule')
  const check = vi.fn()
  await expect(inspectLocalRtl({ sourcePaths: [src] }, check)).rejects.toThrow(/include/)
  expect(check).not.toHaveBeenCalled()
})

function newDraft() {
  const d = offlineTemplate('sync_counter_8bit')
  return {
    projectRoot: root,
    files: [...d.files, d.testbench],
    newProject: {
      projectName: 'demo',
      topModule: d.topModule,
      clockPort: 'clk',
      frequencyMhz: 100,
      mpcContract: 'generic' as const,
      noClock: false,
      testbenchPath: d.testbench.path,
    },
  }
}
it('applies all draft files inside the new project and configures only synthesizable units', async () => {
  const input = newDraft()
  const run = vi.fn<
    (
      args: readonly string[],
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  >(async () => ({
    exitCode: 0,
    stdout: '',
    stderr: '',
  }))
  const result = await createDraftProject(input, { run })
  expect(result.project).toEqual({ projectPath: join(root, 'demo'), workspaceId: 'main' })
  expect(result.written).toHaveLength(2)
  expect(run.mock.calls[1][0]).toContain(
    'design.rtl=' + JSON.stringify([join(root, 'demo', input.files[0].path)]),
  )
  for (const f of input.files)
    expect(await readFile(join(root, 'demo', f.path), 'utf8')).toBe(f.content)
  await expect(createDraftProject(input, { run })).rejects.toThrow(/EEXIST/)
})
it('rolls back draft sources if configuring ECC fails', async () => {
  const run = vi.fn(async (args: readonly string[]) => {
    if (args[0] === 'project') throw Error('apply rejected')
    return { exitCode: 0, stdout: '', stderr: '' }
  })
  await expect(createDraftProject(newDraft(), { run })).rejects.toThrow(/apply rejected/)
  expect(await readdir(root)).toEqual(['src'])
})

it('preflights verified design sources only after intake selection', async () => {
  const assess = vi.fn(async () => ({ error: '体检暂不可用' }))
  const draft = offlineTemplate('sync_counter_8bit')
  await writeFile(join(src, 'top.v'), draft.files[0].content)
  await writeFile(join(src, 'tb.v'), draft.testbench.content)
  const input = { sourcePaths: [src], topModule: draft.topModule }
  await inspectLocalRtl({ ...input, runVerification: false }, undefined, assess)
  expect(assess).not.toHaveBeenCalled()
  const inspected = await inspectLocalRtl(input, undefined, assess)
  expect(inspected.ppa?.error).toContain('暂不可用')
  expect(assess).toHaveBeenCalledWith(
    expect.objectContaining({
      files: [{ path: '0.v', content: draft.files[0].content }],
    }),
  )
}, 70000)

it('reuses existing project RTL from ecc.toml, filelist and nested subdirectories without basename collision', async () => {
  const proj = join(root, 'existing_proj')
  await mkdir(join(proj, 'rtl', 'sub_a'), { recursive: true })
  await mkdir(join(proj, 'rtl', 'sub_b'), { recursive: true })
  await writeFile(
    join(proj, 'rtl', 'sub_a', 'unit.v'),
    'module sub_a(input a, output y); assign y = a; endmodule',
  )
  await writeFile(
    join(proj, 'rtl', 'sub_b', 'unit.v'),
    'module top_mod(input clk, input a, output reg y); wire w; sub_a u0(.a(a), .y(w)); always @(posedge clk) y <= w; endmodule',
  )
  await writeFile(join(proj, 'rtl', 'sources.f'), 'sub_a/unit.v\nsub_b/unit.v\n')
  await writeFile(
    join(proj, 'ecc.toml'),
    '[design]\nname = "existing_proj"\ntop = "top_mod"\nrtl = ["rtl/sources.f"]\nclock_port = "clk"\nfrequency_mhz = 80\n',
  )

  const sourcesList = await resolveProjectRtlSources(proj)
  expect(sourcesList).toEqual([
    join(proj, 'rtl', 'sub_a', 'unit.v'),
    join(proj, 'rtl', 'sub_b', 'unit.v'),
  ])

  const inspected = await inspectLocalRtl({
    projectRoot: proj,
    sourcePaths: [],
    runVerification: false,
  })
  expect(inspected.files.map((f) => f.relativePath)).toEqual([
    'rtl/sub_a/unit.v',
    'rtl/sub_b/unit.v',
  ])
  expect(inspected.topCandidates).toEqual(['top_mod'])
  expect(inspected.clockCandidates).toEqual(['clk'])
})

const projectGeometry = ['mode = "lazy"', 'snapshot = false']
it.each(projectGeometry)('preserves the existing project’s %s', async (geometry) => {
  const proj = join(root, 'npc_proj')
  await mkdir(join(proj, 'rtl'), { recursive: true })
  await mkdir(join(proj, 'ws_0001'), { recursive: true })
  const draft = offlineTemplate('sync_counter_8bit')
  await writeFile(join(proj, 'rtl', 'counter.v'), draft.files[0].content)
  await writeFile(
    join(proj, 'ecc.toml'),
    `[design]\nname = "npc_proj"\ntop = "${draft.topModule}"\nrtl = ["rtl/counter.v"]\nclock_port = "clk"\nfrequency_mhz = 100\n[pdk]\nroot = "/pdk/ics55"\n[params.geometry]\n${geometry}\n[params.replay]\nenabled = false\n[params.sta]\nmax_parallel_corners = 2\n`,
  )
  await writeFile(
    join(proj, 'project.json'),
    JSON.stringify({
      version: 1,
      project_id: 'npc_proj',
      name: 'npc_proj',
      design_name: 'npc_proj',
      root_path: proj,
      base_design: { rtl_list: ['rtl/counter.v'] },
      workspaces: [{ workspace_id: 'ws_0001', workspace_path: join(proj, 'ws_0001') }],
    }),
  )
  const run = vi.fn<
    (
      args: readonly string[],
    ) => Promise<{ exitCode: number; stdout: string; stderr: string }>
  >(async () => ({ exitCode: 0, stdout: '', stderr: '' }))

  const result = await createWorkspaceFromIntake(
    {
      projectName: 'npc_proj',
      targetDirectory: proj,
      existingProjectRoot: proj,
      importMode: 'reference',
      sourcePaths: [],
      topModule: draft.topModule,
      clockPort: 'clk',
      frequencyMhz: 150,
      noClock: false,
      mpcContract: 'generic',
    },
    { run },
  )

  expect(result).toEqual({ projectPath: proj, workspaceId: 'ws_0002' })
  // Workspace settings leave the project's explicit Replay and STA choices intact.
  expect(run).toHaveBeenCalledTimes(1)
  expect(run.mock.calls[0][0].slice(0, 5)).toEqual([
    'workspace',
    'create',
    'ws_0002',
    '--project',
    proj,
  ])
  expect(run.mock.calls[0][0].filter((_, i, args) => args[i - 1] === '--set')).toEqual([
    'geometry.clock_tree=true',
    'design.frequency_mhz=150',
  ])
})
