import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { courseLabs } from '../../../../courseLabs'
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { EccCliProcess } from '../eccCli/cliProcess'
import { readProjectManifest, readWorkspaceFlow } from '../eccCli/persistedState'
import { EccCliRuntimeService } from '../eccCli/runtimeService'
import { createDemoProject } from './demoTemplateService'

let targetDirectory: string
beforeEach(async () => {
  targetDirectory = await realpath(await mkdtemp(join(tmpdir(), 'ecos-demo-')))
})
afterEach(async () => {
  await rm(targetDirectory, { recursive: true, force: true })
})

const wrapper = process.env.ECOS_REAL_ECC_WRAPPER
const pdkRoot = process.env.ECOS_REAL_PDK_ROOT
it.runIf(wrapper && pdkRoot).each([...BUILTIN_DEMO_TEMPLATES, ...courseLabs])(
  'checks and opens $id through the real ECC CLI',
  async (template) => {
    const resolveLaunch = () => ({ command: wrapper! })
    const cli = new EccCliProcess({ resolveLaunch })
    const { projectPath, workspacePath, workspaceId } = await createDemoProject(
      { templateId: template.id, targetDirectory, pdkRoot },
      cli,
    )
    await cli.run(['check', '--project', projectPath, '--plain'])
    const manifest = await readProjectManifest(projectPath)
    expect(manifest.base_design.top_module).toBe(template.topModule)
    expect(manifest.workspaces[0]).toMatchObject({
      workspace_id: workspaceId,
      workspace_path: workspacePath,
    })
    const { steps } = await readWorkspaceFlow(workspacePath)
    expect(steps[0].name).toBe('synthesis')
    for (const step of template.skipSteps)
      expect(steps.map((s) => s.name)).not.toContain(step)
    if (template.id === 'dual_pll_ctrl') {
      expect(steps.at(-1)?.name).toBe('rcx')
      const params = await readFile(join(workspacePath, 'home/params.toml'), 'utf8')
      const pll = join(await realpath(pdkRoot!), 'IP/PLL/ics55_ecos_pll')
      expect(params).toContain(join(pll, 'lef/PLL_TOP.lef'))
      expect(params).toContain(join(pll, 'lib/PLL_TOP_max.lib'))
    }
    const runtime = new EccCliRuntimeService({ resolveLaunch })
    try {
      const session = await runtime.openWorkspace({ directory: workspacePath })
      expect(session.workspaceId).toBe(workspaceId)
    } finally {
      await runtime.shutdown()
    }
  },
  90000,
)

function fakeCli() {
  return {
    run: vi.fn<
      (
        args: readonly string[],
      ) => Promise<{ exitCode: number; stderr: string; stdout: string }>
    >(async () => ({
      exitCode: 0,
      stderr: '',
      stdout: '',
    })),
  }
}

it.each([...BUILTIN_DEMO_TEMPLATES, ...courseLabs])(
  'writes $id and configures its exact sources, steps and workspace',
  async (template) => {
    const cli = fakeCli()
    const root = join(targetDirectory, template.id)
    const { workspaceId, from, to, sets } = template.defaultWorkspace
    const result = await createDemoProject(
      { targetDirectory, templateId: template.id, pdkRoot: targetDirectory },
      cli,
    )
    expect(result).toEqual({
      projectPath: root,
      workspaceId,
      workspacePath: join(root, workspaceId),
    })
    expect((await stat(root)).mode & 0o777).toBe(0o700)
    for (const file of template.files) {
      const path =
        file.path === 'macro.json' || file.kind === 'rtl'
          ? file.path
          : join('rtl', file.path)
      expect(await readFile(join(root, path), 'utf8')).toBe(file.content)
    }
    const [init, apply, flow, workspace] = cli.run.mock.calls.map(([args]) => args)
    expect(init).toEqual([
      'init',
      root,
      '--project-name',
      template.id,
      '--design-name',
      template.designName,
    ])
    const rtl = template.files
      .filter((f) => f.kind === 'rtl')
      .map((f) => join(root, f.path))
    expect(apply.slice(0, 5)).toEqual([
      'project',
      'apply',
      '--project',
      root,
      '--no-wait',
    ])
    expect(apply.filter((_, i) => apply[i - 1] === '--set')).toEqual([
      'design.top=' + template.topModule,
      'design.rtl=' + JSON.stringify(rtl),
      'flow.preset=' + template.flowPreset,
      'flow.no_clock=' + template.noClock,
      ...(template.noClock
        ? []
        : [
            'design.clock_port=' + template.clockPort,
            'design.frequency_mhz=' + template.frequencyMhz,
          ]),
      'pdk.root=' + targetDirectory,
      ...template.params,
    ])
    expect(apply.slice(-2)).toEqual(['--unset', 'design.sdc'])
    expect(flow).toEqual([
      'flow',
      'edit',
      '--project',
      root,
      '--yes',
      ...template.skipSteps.flatMap((step) => ['--disable', step]),
    ])
    expect(workspace.slice(0, 7)).toEqual([
      'workspace',
      'create',
      workspaceId,
      '--project',
      root,
      '--path',
      result.workspacePath,
    ])
    expect(workspace.slice(workspace.indexOf('--no-wait') + 1)).toEqual([
      ...(from ? ['--from', from] : []),
      ...(to ? ['--to', to] : []),
      ...(sets ?? []).flatMap((set) => ['--set', set]),
    ])
  },
)

it('rejects unsupported templates, unsafe names and non-directory roots before init', async () => {
  const cli = fakeCli()
  const input = { templateId: 'gcd', targetDirectory }
  for (const projectName of [
    '',
    '..',
    '../escape',
    'a/b',
    'a\\b',
    '-opt',
    'a b',
    'a\0b',
    'a'.repeat(81),
    42,
  ]) {
    await expect(
      createDemoProject({ ...input, projectName: projectName as string }, cli),
    ).rejects.toThrow(/name/)
  }
  await expect(
    createDemoProject({ ...input, templateId: 'unknown' }, cli),
  ).rejects.toThrow(/template/)
  await expect(
    createDemoProject({ ...input, targetDirectory: 'relative' }, cli),
  ).rejects.toThrow(/absolute/)
  await expect(createDemoProject({ ...input, pdkRoot: '/' }, cli)).rejects.toThrow(
    /directory/,
  )
  expect(cli.run).not.toHaveBeenCalled()
  expect(await readdir(targetDirectory)).toEqual([])
})

it('reserves distinct default names and refuses to reuse even an empty explicit destination', async () => {
  const input = { targetDirectory, templateId: 'gcd' }
  const cli = fakeCli()
  const occupied = join(targetDirectory, 'gcd')
  await mkdir(occupied)
  await expect(
    createDemoProject({ ...input, projectName: 'gcd' }, cli),
  ).rejects.toMatchObject({ code: 'EEXIST' })
  expect(cli.run).not.toHaveBeenCalled()
  const results = await Promise.all([
    createDemoProject(input, cli),
    createDemoProject(input, cli),
  ])
  expect(results.map((r) => r.projectPath).sort()).toEqual([
    occupied + '-2',
    occupied + '-3',
  ])
  expect(await readdir(occupied)).toEqual([])
  const custom = fakeCli()
  await createDemoProject({ ...input, projectName: 'My_chip-01' }, custom)
  expect(custom.run.mock.calls[0][0].slice(2)).toEqual([
    '--project-name',
    'My_chip-01',
    '--design-name',
    'gcd',
  ])
  expect(custom.run.mock.calls[1][0].join(' ')).not.toContain('pdk.root=')
})

it.each(['symlink', 'existing file'])(
  'refuses a source tree with an unexpected %s',
  async (obstacle) => {
    const cli = fakeCli()
    const rtl = join(targetDirectory, 'gcd', 'rtl')
    cli.run.mockImplementationOnce(async () => {
      if (obstacle === 'symlink') await symlink(targetDirectory, rtl)
      else {
        await mkdir(rtl)
        await writeFile(join(rtl, 'gcd.v'), 'original')
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    })
    await expect(
      createDemoProject({ targetDirectory, templateId: 'gcd' }, cli),
    ).rejects.toThrow(obstacle === 'symlink' ? /ENOTDIR|ELOOP|Symlink/ : /EEXIST/)
    expect(cli.run).toHaveBeenCalledOnce()
    expect(await readdir(targetDirectory)).toEqual(['gcd'])
    if (obstacle === 'existing file')
      expect(await readFile(join(rtl, 'gcd.v'), 'utf8')).toBe('original')
  },
)

it.each(['init', 'project', 'flow', 'workspace'])(
  'rolls back a new project on %s failure',
  async (fail) => {
    const cli = fakeCli()
    cli.run.mockImplementation(async ([command, root]) => {
      if (command === fail) throw Error('ECC failure')
      if (command === 'init') {
        await writeFile(
          join(root, 'project.json'),
          JSON.stringify({
            schema_version: 1,
            project_id: 'demo',
            name: 'gcd',
            design_name: 'gcd',
            root_path: root,
            base_design: {},
            objectives: {},
            workspaces: [],
          }),
        )
      }
      return { exitCode: 0, stdout: '', stderr: '' }
    })
    await expect(
      createDemoProject({ targetDirectory, templateId: 'gcd' }, cli),
    ).rejects.toThrow('ECC failure')
    expect(await readdir(targetDirectory)).toEqual([])
  },
)

it('preserves a replacement directory if init fails after the project was moved', async () => {
  const cli = fakeCli()
  const root = join(targetDirectory, 'gcd')
  cli.run.mockImplementationOnce(async () => {
    await rename(root, root + '-moved')
    await mkdir(root)
    throw Error('init failed')
  })
  await expect(
    createDemoProject({ targetDirectory, templateId: 'gcd' }, cli),
  ).rejects.toThrow('init failed')
  expect(await readdir(root)).toEqual([])
})

it('keeps the UART scoreboard and the high-utilization recovery exercise reproducible', () => {
  const [uart, rescue] = courseLabs
  expect(uart.files.find((file) => file.kind === 'testbench')?.content).toContain(
    '$fatal',
  )
  expect(uart.files.find((file) => file.path === 'LAB.md')?.content).toContain('评分标准')
  expect(rescue.defaultWorkspace.sets).toContain('floorplan.core_util=0.78')
  expect(rescue.files.find((file) => file.path === 'LAB.md')?.content).toContain(
    '保持时钟',
  )
  for (const course of courseLabs) {
    expect(course.expectedEndStep).toBe(course.defaultWorkspace.to)
    expect(course.skippedChecks).toEqual([
      'emir',
      'lvs',
      'drc',
      'antenna_check',
      'post_route_lec',
      'sta',
      'power_analysis',
    ])
  }
})
