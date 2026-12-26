import { courseLabs } from '../../../../courseLabs'
import { lstat, mkdir, rmdir, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getBuiltinDemoTemplate } from '@ecos/ai-core/demos'
import type {
  DesktopDemoCreateProjectRequest,
  DesktopDemoCreateProjectResult,
} from '@ecos-studio/shared'
import {
  createdProjectRoot,
  removeCreatedProjectRoot,
} from '../eccCli/createdProjectRoot'
import { sourceRoot, withSourceDirectory } from '../studioSourcesJail'
import { createIntakeWorkspace, type EccRunner } from './localRtlIntakeService'
import { ensureSourceParent } from './rtlChecks'

async function reserveDirectory(parent: string, id: string, name?: string) {
  if (
    name !== undefined &&
    (typeof name !== 'string' || !/^\p{L}[\p{L}\p{N}_.-]{0,79}$/u.test(name))
  )
    throw Error('Invalid project name')

  // Reserve the name atomically, including when two windows choose the same demo.
  return withSourceDirectory(parent, async (dir, verify) => {
    for (let index = 1; ; index++) {
      const candidate = name ?? (index === 1 ? id : id + '-' + index)
      try {
        await mkdir(join(dir, candidate), { mode: 0o700 })
      } catch (error) {
        if (name === undefined && (error as NodeJS.ErrnoException).code === 'EEXIST')
          continue
        throw error
      }
      await verify()
      return join(parent, candidate)
    }
  })
}

export async function createDemoProject(
  input: DesktopDemoCreateProjectRequest,
  cli: EccRunner,
): Promise<DesktopDemoCreateProjectResult> {
  const template =
    courseLabs.find((lab) => lab.id === input.templateId) ??
    getBuiltinDemoTemplate(input.templateId)
  if (!template) throw Error('Unknown demo template')
  const parent = await sourceRoot(input.targetDirectory)
  const pdk = input.pdkRoot === undefined ? undefined : await sourceRoot(input.pdkRoot)
  const root = await reserveDirectory(parent, template.id, input.projectName)
  const created = await createdProjectRoot('absent', root)
  try {
    await cli.run([
      'init',
      root,
      '--project-name',
      basename(root),
      '--design-name',
      template.designName,
    ])
    const rtl: string[] = []
    for (const file of template.files) {
      // Filelists refer to their sibling RTL files. ECC reads macro.json at the project root.
      const path =
        file.kind === 'rtl' || file.path === 'macro.json' ? file.path : 'rtl/' + file.path
      const directory = await ensureSourceParent(root, path)
      await withSourceDirectory(directory, (dir) =>
        writeFile(join(dir, basename(path)), file.content, { flag: 'wx', mode: 0o600 }),
      )
      if (file.kind === 'rtl') rtl.push(join(root, path))
    }

    const settings = [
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
      ...(pdk ? ['pdk.root=' + pdk] : []),
      // ECC resolves LEF and Liberty overrides relative to pdk.root.
      ...template.params,
    ]
    await cli.run(
      [
        'project',
        'apply',
        '--project',
        root,
        '--no-wait',
        ...settings.flatMap((setting) => ['--set', setting]),
        // Drop init's sample SDC so ECC uses the template clock settings.
        '--unset',
        'design.sdc',
      ],
      { cwd: root },
    )
    if (template.skipSteps.length) {
      await cli.run(
        [
          'flow',
          'edit',
          '--project',
          root,
          '--yes',
          ...template.skipSteps.flatMap((step) => ['--disable', step]),
        ],
        { cwd: root },
      )
    }
    const workspace = template.defaultWorkspace
    const { workspaceId, sets } = workspace
    await createIntakeWorkspace(cli, root, workspaceId, sets, {
      ...workspace,
      pdkRoot: pdk,
      preset: template.flowPreset,
    })
    return { projectPath: root, workspaceId, workspacePath: join(root, workspaceId) }
  } catch (error) {
    // Before init publishes a manifest, only the original empty directory is safe to remove.
    const current = await lstat(root).catch(() => undefined)
    if (current?.dev === created.dev && current.ino === created.ino) {
      await rmdir(root).catch(() =>
        removeCreatedProjectRoot(root, created).catch(() => false),
      )
    }
    throw error
  }
}
