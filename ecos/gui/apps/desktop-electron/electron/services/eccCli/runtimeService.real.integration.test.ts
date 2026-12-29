import type {
  EccRuntimeOperation,
  EccWorkspaceCreateRequest,
  EccWorkspaceCreateValidationRequest,
} from '@ecos-studio/shared'
import { randomUUID } from 'node:crypto'
import {
  access,
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { EccCliRuntimeService } from './runtimeService'
import { projectNeedsCliMigration } from './legacyMigration'
import { readWorkspaceFlow } from './persistedState'
import { scaffoldDesignTemplate } from '../studioSourcesService'

const enabled = process.env.ECOS_REAL_ECC_INTEGRATION === '1'
const describeReal = enabled ? describe : describe.skip

describeReal('ECC CLI runtime real integration', () => {
  const services: EccCliRuntimeService[] = []
  let testRoot = ''

  afterAll(async () => {
    await Promise.allSettled(services.map((service) => service.shutdown()))
    if (testRoot && process.env.ECOS_REAL_ECC_KEEP !== '1') {
      await removeTree(testRoot)
    }
  })

  it('creates a Workspace from a scaffolded design and its clock constraint', async () => {
    const root = await realpath(
      await mkdtemp(join(requiredPath('ECOS_REAL_TEST_PARENT'), 'ecos-gui-scaffold.')),
    )
    const service = createService(requiredPath('ECOS_REAL_ECC_WRAPPER'))
    services.push(service)
    try {
      const scaffold = await scaffoldDesignTemplate(root, 'gcd')
      const rtl = scaffold.rtlFiles[0]!
      const workspace = join(root, 'ws_0001')
      const request = workspaceRequest(
        root,
        workspace,
        requiredPath('ECOS_REAL_PDK_ROOT'),
        rtl,
      )
      request.projectMode = 'create'
      request.workspaceSpec.inputs = [
        { inputId: 'rtl', role: 'rtl' },
        { inputId: 'sdc', role: 'sdc' },
      ]
      request.workspaceBindings.inputs = { rtl, sdc: scaffold.sdcFile }
      const check = previewRequest(request)

      const before = await treeContents(root)
      const checked = await service.validateWorkspaceCreate(check)
      expect(checked.availability).toBe('checked')
      expect(checked.issues.filter((issue) => issue.severity === 'error')).toEqual([])
      expect(await treeContents(root)).toEqual(before)

      const created = await service.createWorkspace(request)
      expect(created.directory).toBe(workspace)
      expect(
        JSON.parse(await readFile(join(root, 'project.json'), 'utf8')),
      ).toMatchObject({
        root_path: root,
        base_design: { top_module: 'gcd', frequency_mhz: 100 },
      })
      expect(await readFile(scaffold.sdcFile, 'utf8')).toBe(
        'create_clock -name clk -period 10 [get_ports {clk}]\n',
      )
    } finally {
      await service.shutdown()
      await removeTree(root)
    }
  }, 120_000)

  it('checks Workspace creation without changing the Project', async () => {
    const wrapper = requiredPath('ECOS_REAL_ECC_WRAPPER')
    const pdkRoot = requiredPath('ECOS_REAL_PDK_ROOT')
    const rtl = requiredPath('ECOS_REAL_RTL')
    const parent = requiredPath('ECOS_REAL_TEST_PARENT')
    const root = await mkdtemp(join(parent, 'ecos-gui-cli-create-check.'))
    const copiesBefore = await createCheckCopies()
    try {
      const projectRoot = join(root, 'project')
      const service = createService(wrapper)
      services.push(service)
      await service.mutateProjectManifest(projectRoot, {
        designName: 'gcd',
        name: 'GUI CLI Create Check',
        projectType: 'backend',
        type: 'create',
      })
      const request = previewRequest(
        workspaceRequest(projectRoot, join(projectRoot, 'ws_0001'), pdkRoot, rtl),
      )
      request.workspaceSpec.parameters = { 'design.frequency_mhz': 50 }
      const before = await treeContents(projectRoot)

      const result = await service.validateWorkspaceCreate(request)
      // Older ECC rehearses the whole import/apply/create sequence. Native
      // preview inspects the saved project, which does not yet declare RTL.
      if (result.pendingProjectChanges) {
        expect(result).toMatchObject({
          availability: 'unavailable',
          plan: { steps: ['synthesis'] },
        })
        expect(result.issues).toContainEqual(
          expect.objectContaining({ code: 'config.invalid', severity: 'error' }),
        )
      } else {
        expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([])
        expect(result).toMatchObject({
          availability: 'checked',
          plan: { steps: ['synthesis'] },
        })
      }

      const invalid = await service.validateWorkspaceCreate({
        ...request,
        workspaceSpec: {
          ...request.workspaceSpec,
          parameters: { 'design.frequency_mhz': -5 },
        },
      })
      expect(invalid.issues).toContainEqual(
        expect.objectContaining({ severity: 'error' }),
      )
      if (!result.pendingProjectChanges)
        expect(invalid.issues).toContainEqual(
          expect.objectContaining({
            code: 'invalid_project_value',
            path: 'project apply',
          }),
        )

      const missing = await service.validateWorkspaceCreate({
        ...request,
        workspaceBindings: {
          ...request.workspaceBindings,
          inputs: { rtl: join(root, 'missing.v') },
        },
      })
      if (result.pendingProjectChanges)
        expect(missing).toMatchObject({
          availability: 'unavailable',
          pendingProjectChanges: true,
        })
      else
        expect(missing.issues).toContainEqual(
          expect.objectContaining({
            code: 'rtl_source_not_found',
            path: 'rtl import',
            severity: 'error',
          }),
        )
      expect(await treeContents(projectRoot)).toEqual(before)

      const newProjectRoot = join(root, 'new-project')
      const newProject = await service.validateWorkspaceCreate({
        ...request,
        projectMode: 'create',
        projectRoot: newProjectRoot,
        targetDirectory: join(newProjectRoot, 'ws_0001'),
      })
      expect(newProject.issues.filter((issue) => issue.severity === 'error')).toEqual([])
      expect(newProject).toMatchObject({
        availability: 'checked',
        plan: { steps: ['synthesis'] },
      })
      await expect(access(newProjectRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await createCheckCopies()).toEqual(copiesBefore)
    } finally {
      if (process.env.ECOS_REAL_ECC_KEEP !== '1') {
        await rm(root, { force: true, recursive: true })
      }
    }
  }, 120_000)

  it('forks a managed Workspace with its completed prefix and preserves the source', async () => {
    const service = createService(requiredPath('ECOS_REAL_ECC_WRAPPER'))
    const root = await mkdtemp(
      join(requiredPath('ECOS_REAL_TEST_PARENT'), 'ecos-cli-fork.'),
    )
    try {
      const projectRoot = join(root, 'project')
      const directory = join(projectRoot, 'source')
      const targetDirectory = join(projectRoot, 'trial')
      const request = workspaceRequest(
        projectRoot,
        directory,
        requiredPath('ECOS_REAL_PDK_ROOT'),
        requiredPath('ECOS_REAL_RTL'),
      )
      const created = await service.createWorkspace({
        ...request,
        projectMode: 'create',
        workspaceSpec: {
          ...request.workspaceSpec,
          flow: {
            flowId: 'rtl2gds',
            fromStepId: 'synthesis',
            throughStepId: 'pre_floorplan',
          },
        },
      })
      await runFlow(service, created.workspaceHandle, requiredRevision(created), false)
      const before = await treeContents(directory)
      const fork = await service.deriveWorkspace({
        workspaceHandle: created.workspaceHandle,
        directory,
        targetDirectory,
        resetFromStep: 'pre_floorplan',
        commandId: randomUUID(),
      })
      expect(fork).toMatchObject({
        directory: targetDirectory,
        workspaceId: 'trial',
        workspaceRevision: 1,
      })
      await expect(service.workspaceSession(fork.workspaceHandle)).resolves.toEqual(fork)
      expect((await readWorkspaceFlow(targetDirectory)).steps).toMatchObject([
        { name: 'synthesis', state: 'Success' },
        { name: 'pre_floorplan', state: 'Unstart' },
      ])
      const outputs = await service.workspaceStepOutputs(targetDirectory, 'synthesis')
      const netlist = outputs.steps[0]?.verilog
      if (!netlist?.exists) throw new Error('Missing synthesis netlist in the fork')
      expect(await readFile(join(targetDirectory, netlist.path), 'base64')).toBe(
        before[join(directory, netlist.path)],
      )
      expect(await treeContents(directory)).toEqual(before)
    } finally {
      await service.shutdown()
      if (process.env.ECOS_REAL_ECC_KEEP !== '1') {
        await removeTree(root)
      }
    }
  }, 120_000)

  it('executes the backend GUI project and workspace lifecycle through ECC CLI', async () => {
    const wrapper = requiredPath('ECOS_REAL_ECC_WRAPPER')
    const pdkRoot = requiredPath('ECOS_REAL_PDK_ROOT')
    const rtl = requiredPath('ECOS_REAL_RTL')
    const parent = requiredPath('ECOS_REAL_TEST_PARENT')
    await Promise.all([access(wrapper), access(pdkRoot), access(rtl), access(parent)])

    testRoot = await mkdtemp(join(parent, 'ecos-gui-cli-integration.'))
    const projectRoot = join(testRoot, 'project')
    const workspaceRoot = join(projectRoot, 'ws_0001')
    const service = createService(wrapper)
    services.push(service)

    const createdProject = await service.mutateProjectManifest(projectRoot, {
      designName: 'gcd',
      name: 'GUI CLI Integration',
      projectType: 'backend',
      type: 'create',
    })
    expect(createdProject.root_path).toBe(resolve(projectRoot))
    expect(createdProject.workspaces).toEqual([])

    const catalog = await service.describeWorkspaceSpec()
    expect(catalog.flowDefinitions).toEqual(
      expect.arrayContaining([expect.objectContaining({ flowId: 'rtl2gds' })]),
    )

    const request = workspaceRequest(projectRoot, workspaceRoot, pdkRoot, rtl)
    // Bind an explicit primary clock for the frequency-ownership check below.
    // An untouched project placeholder is intentionally dropped on workspace creation.
    const sdc = join(projectRoot, 'timing_constraints_template.tcl')
    request.workspaceSpec.inputs = [
      { inputId: 'rtl', role: 'rtl' },
      { inputId: 'sdc', role: 'sdc' },
    ]
    request.workspaceBindings.inputs = { rtl, sdc }
    const created = await service.createWorkspace(request)
    expect(created).toMatchObject({
      directory: workspaceRoot,
      workspaceId: 'ws_0001',
    })
    expect(created.reused).not.toBe(true)

    const reused = await service.openWorkspace({ directory: workspaceRoot })
    expect(reused).toMatchObject({
      directory: workspaceRoot,
      reused: true,
      workspaceHandle: created.workspaceHandle,
    })
    const discovered = await service.discoverProject(workspaceRoot)
    expect(discovered).toMatchObject({ projectRoot })

    await service.applyProjectSettings(projectRoot, ['design.frequency_mhz=110'], [])
    let current = await service.workspaceSession(created.workspaceHandle)
    const currentRevision = requiredRevision(current)
    const refreshed = await service.refreshConfig({
      expectedWorkspaceRevision: currentRevision,
      force: false,
      workspaceHandle: current.workspaceHandle,
    })
    const refreshedRevision = requiredRevision(refreshed)
    expect(refreshedRevision).toBeGreaterThan(currentRevision)

    // The timing input owns this clock. Reject the edit without advancing the revision.
    await expect(
      service.updateWorkspaceConfiguration({
        commandId: randomUUID(),
        configuration: {
          design: {},
          parameters: { 'design.frequency_mhz': 125 },
          pdk: {},
        },
        expectedWorkspaceRevision: refreshedRevision,
        workspaceHandle: created.workspaceHandle,
      }),
    ).rejects.toThrow(/primary_clocks/)
    const updated = await service.updateWorkspaceConfiguration({
      commandId: randomUUID(),
      configuration: {
        design: {},
        parameters: { 'synthesis.slang_args': ['--allow-hierarchical-const'] },
        pdk: {},
      },
      expectedWorkspaceRevision: refreshedRevision,
      workspaceHandle: created.workspaceHandle,
    })
    const updatedRevision = requiredRevision(updated)
    expect(updatedRevision).toBeGreaterThan(refreshedRevision)
    const synthesisConfiguration = await service.readWorkspaceStepConfiguration({
      step: 'synthesis',
      workspaceHandle: created.workspaceHandle,
    })
    expect(synthesisConfiguration).toMatchObject({ status: 'available' })
    if (synthesisConfiguration.status !== 'available') {
      throw new Error('Synthesis configuration is unavailable')
    }
    expect(
      synthesisConfiguration.parameters.find(
        (parameter) => parameter.param === 'synthesis.slang_args',
      )?.value,
    ).toEqual(['--allow-hierarchical-const'])

    const managedRefresh = await service.updateWorkspace({
      commandId: randomUUID(),
      expectedWorkspaceRevision: updatedRevision,
      workspaceBindings: request.workspaceBindings,
      workspaceHandle: created.workspaceHandle,
      workspaceSpec: {
        ...request.workspaceSpec,
        parameters: { 'synthesis.slang_args': [] },
      },
    })
    const managedRevision = requiredRevision(managedRefresh)
    expect(managedRevision).toBeGreaterThan(updatedRevision)

    current = await runFlow(service, created.workspaceHandle, managedRevision, false)
    current = await runFlow(
      service,
      created.workspaceHandle,
      requiredRevision(current),
      true,
    )
    const stepOperation = await service.startStepOperation({
      expectedWorkspaceRevision: requiredRevision(current),
      idempotencyKey: randomUUID(),
      rerun: true,
      step: 'synthesis',
      workspaceHandle: created.workspaceHandle,
    })
    await expectSucceeded(service, created.workspaceHandle, stepOperation)
    current = await service.workspaceSession(created.workspaceHandle)

    const revisionBeforeReset = requiredRevision(current)
    const reset = await service.resetFlow({
      expectedWorkspaceRevision: revisionBeforeReset,
      workspaceHandle: created.workspaceHandle,
    })
    expect(requiredRevision(reset)).toBeGreaterThan(revisionBeforeReset)

    const secondRoot = join(projectRoot, 'ws_0002')
    const second = await service.createWorkspace(
      // The project already imported its design RTL with the first create;
      // this workspace reuses it (no rtl input).
      workspaceRequest(projectRoot, secondRoot, pdkRoot, undefined, 'ws-2'),
    )
    expect(second.workspaceId).toBe('ws_0002')
    await service.closeWorkspace({ workspaceHandle: second.workspaceHandle })
    const afterDelete = await service.mutateProjectManifest(projectRoot, {
      deleteDirectory: true,
      type: 'delete-workspace',
      workspaceId: second.workspaceId,
    })
    expect(afterDelete.workspaces.map((workspace) => workspace.workspace_id)).toEqual([
      'ws_0001',
    ])
    await expect(access(secondRoot)).rejects.toThrow(/ENOENT/)

    await service.closeWorkspace({ workspaceHandle: created.workspaceHandle })
    await service.shutdown()

    const legacyRoot = join(projectRoot, 'runs', 'ws_0001')
    await mkdir(join(projectRoot, 'runs'), { recursive: true })
    await rename(workspaceRoot, legacyRoot)
    const manifestPath = join(projectRoot, 'project.json')
    const legacyManifest = JSON.parse(await readFile(manifestPath, 'utf8'))
    legacyManifest.root_path = '/legacy/location/project'
    legacyManifest.workspaces[0].workspace_path = 'runs/ws_0001'
    await writeFile(manifestPath, `${JSON.stringify(legacyManifest, null, 2)}\n`)
    expect(await projectNeedsCliMigration(projectRoot)).toBe(true)

    const restarted = createService(wrapper)
    services.push(restarted)
    const beforeOpen = await treeContents(projectRoot)
    const migrated = await restarted.openWorkspace({ directory: legacyRoot })
    const migratedManifest = await restarted.loadProjectManifest(projectRoot)
    if (migratedManifest.project_migration?.status === 'legacy-readonly') {
      // Pinned ECC removed migrate. Other migration failures must still fail this test.
      expect(migratedManifest.project_migration.reason).toMatch(
        /No such command ['"]migrate['"]/,
      )
      expect(migrated).toMatchObject({ directory: legacyRoot, workspaceId: 'ws_0001' })
      await expect(
        restarted.deriveWorkspace({
          directory: legacyRoot,
          targetDirectory: join(projectRoot, 'trial'),
          resetFromStep: 'synthesis',
          workspaceHandle: migrated.workspaceHandle,
        }),
      ).rejects.toThrow(/read-only/)
      expect(await treeContents(projectRoot)).toEqual(beforeOpen)
      return
    }
    expect(migrated).toMatchObject({
      directory: workspaceRoot,
      workspaceId: 'ws_0001',
    })
    await expect(access(legacyRoot)).rejects.toThrow(/ENOENT/)
    await access(workspaceRoot)
    expect(migratedManifest).toMatchObject({
      root_path: projectRoot,
      workspaces: [
        expect.objectContaining({
          workspace_id: 'ws_0001',
          workspace_path: workspaceRoot,
        }),
      ],
    })
  }, 240_000)
})

/** The temporary Project copies of creation checks that still exist. */
async function createCheckCopies(): Promise<string[]> {
  return (await readdir(tmpdir())).filter((name) => name.startsWith('ecos-create-check-'))
}

/** Every file below `root` with its content, to prove a check wrote nothing. */
async function treeContents(root: string): Promise<Record<string, string>> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true })
  const files = entries
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name))
    .sort()
  return Object.fromEntries(
    await Promise.all(
      files.map(async (path) => [path, await readFile(path, 'base64')] as const),
    ),
  )
}

function createService(wrapper: string): EccCliRuntimeService {
  return new EccCliRuntimeService({
    envProvider: () => ({ ...process.env, ELECTRON_RUN_AS_NODE: undefined }),
    resolveLaunch: () => ({ command: wrapper }),
    runtimeId: 'ecos-gui-real-integration',
  })
}

function previewRequest(request: EccWorkspaceCreateRequest) {
  const draft: EccWorkspaceCreateValidationRequest & { commandId?: string } = {
    ...request,
  }
  delete draft.commandId
  return draft
}

function workspaceRequest(
  projectRoot: string,
  targetDirectory: string,
  pdkRoot: string,
  rtl?: string,
  commandId = 'ws-1',
): EccWorkspaceCreateRequest {
  // A fresh project passes the RTL source once (imported into the project
  // rtl/ folder); later workspaces in the same project reuse it.
  const rtlInputs = rtl ? [{ inputId: 'rtl', role: 'rtl' }] : []
  const rtlBindings = rtl ? { rtl } : {}
  return {
    commandId,
    projectMode: 'select',
    projectName: 'GUI CLI Integration',
    projectRoot,
    targetDirectory,
    workspaceBindings: { inputs: rtlBindings, pdk: { root: pdkRoot } },
    workspaceSpec: {
      design: { clockPort: 'clk', name: 'gcd', topModule: 'gcd' },
      flow: {
        flowId: 'syn_sta',
        fromStepId: 'synthesis',
        throughStepId: 'synthesis',
      },
      inputs: rtlInputs,
      parameters: { 'design.frequency_mhz': 100 },
      pdk: { familyId: 'ics55' },
    },
  }
}

async function runFlow(
  service: EccCliRuntimeService,
  workspaceHandle: string,
  expectedWorkspaceRevision: number,
  rerun: boolean,
) {
  const operation = await service.startFlowOperation({
    expectedWorkspaceRevision,
    idempotencyKey: randomUUID(),
    rerun,
    workspaceHandle,
  })
  await expectSucceeded(service, workspaceHandle, operation)
  return await service.workspaceSession(workspaceHandle)
}

async function expectSucceeded(
  service: EccCliRuntimeService,
  workspaceHandle: string,
  operation: EccRuntimeOperation,
): Promise<void> {
  const terminal = await service.waitForOperation({
    operationId: operation.operationId,
    workspaceHandle,
  })
  if (terminal.state !== 'succeeded') {
    const log = await service
      .operationLog({ operationId: operation.operationId, workspaceHandle })
      .then((result) => result.content)
      .catch(() => '')
    throw new Error(`ECC operation ${operation.operationId} ${terminal.state}:\n${log}`)
  }
}

function requiredPath(name: string): string {
  const value = process.env[name]?.trim()
  if (!value) throw new Error(`${name} is required for the real ECC integration test`)
  return resolve(value)
}

function requiredRevision(value: { workspaceRevision?: number }): number {
  if (!Number.isInteger(value.workspaceRevision) || Number(value.workspaceRevision) < 1) {
    throw new Error('Workspace revision is unavailable')
  }
  return Number(value.workspaceRevision)
}

async function unsealDirectoryTree(root: string): Promise<void> {
  let info
  try {
    info = await lstat(root)
  } catch {
    return
  }
  if (!info.isDirectory()) return
  await chmod(root, 0o700).catch(() => undefined)
  const entries = await readdir(root, { withFileTypes: true }).catch(() => [])
  await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => unsealDirectoryTree(join(root, entry.name))),
  )
}

async function removeTree(root: string): Promise<void> {
  await unsealDirectoryTree(root)
  await rm(root, { force: true, recursive: true })
}
