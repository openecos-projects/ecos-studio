import type { EccRuntimeOperation, EccWorkspaceCreateRequest } from '@ecos-studio/shared'
import { randomUUID } from 'node:crypto'
import { access, mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { EccCliRuntimeService } from './runtimeService'

const enabled = process.env.ECOS_REAL_ECC_INTEGRATION === '1'
const describeReal = enabled ? describe : describe.skip

describeReal('ECC CLI runtime real integration', () => {
  const services: EccCliRuntimeService[] = []
  let testRoot = ''

  afterAll(async () => {
    await Promise.allSettled(services.map((service) => service.shutdown()))
    if (testRoot && process.env.ECOS_REAL_ECC_KEEP !== '1') {
      await rm(testRoot, { force: true, recursive: true })
    }
  })

  it('checks Workspace creation on a copy without changing the Project', async () => {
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
      const { commandId: _commandId, ...request } = workspaceRequest(
        projectRoot,
        join(projectRoot, 'ws_0001'),
        pdkRoot,
        rtl,
      )
      const before = await treeContents(projectRoot)

      const result = await service.validateWorkspaceCreate(request)
      expect(result).toMatchObject({
        availability: 'checked',
        plan: { steps: ['synthesis'] },
      })
      expect(result.issues.filter((issue) => issue.severity === 'error')).toEqual([])

      const invalid = await service.validateWorkspaceCreate({
        ...request,
        workspaceSpec: {
          ...request.workspaceSpec,
          parameters: { 'design.frequency_mhz': -5 },
        },
      })
      expect(invalid.issues).toContainEqual(
        expect.objectContaining({
          code: 'invalid_project_value',
          path: 'project apply',
          severity: 'error',
        }),
      )

      const missing = await service.validateWorkspaceCreate({
        ...request,
        workspaceBindings: {
          ...request.workspaceBindings,
          inputs: { rtl: join(root, 'missing.v') },
        },
      })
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
      expect(newProject).toMatchObject({
        availability: 'checked',
        plan: { steps: ['synthesis'] },
      })
      expect(newProject.issues.filter((issue) => issue.severity === 'error')).toEqual([])
      await expect(access(newProjectRoot)).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await createCheckCopies()).toEqual(copiesBefore)
    } finally {
      if (process.env.ECOS_REAL_ECC_KEEP !== '1') {
        await rm(root, { force: true, recursive: true })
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
    const created = await service.createWorkspace(request)
    expect(created).toMatchObject({
      directory: workspaceRoot,
      workspaceId: 'ws_0001',
    })
    expect(created.reused).not.toBe(true)

    const flowPath = join(workspaceRoot, 'home', 'flow.json')
    const originalFlow = await readFile(flowPath, 'utf8')
    const replayKey = 'a'.repeat(64)
    const replay = await service.deriveCalibrationReplay(
      created.workspaceHandle,
      replayKey,
    )
    expect(replay.directory).toBe(join(projectRoot, `calibration-${replayKey}`))
    const replayOperation = await service.startFlowOperation({
      expectedWorkspaceRevision: replay.workspaceRevision,
      idempotencyKey: randomUUID(),
      rerun: true,
      workspaceHandle: replay.workspaceHandle,
    })
    await expectSucceeded(service, replay.workspaceHandle, replayOperation)
    expect(
      await service.deriveCalibrationReplay(created.workspaceHandle, replayKey),
    ).toMatchObject({ workspaceHandle: replay.workspaceHandle })
    expect(await readFile(flowPath, 'utf8')).toBe(originalFlow)
    await service.releaseCalibrationReplay(created.workspaceHandle, replayKey)
    await service.releaseCalibrationReplay(created.workspaceHandle, replayKey)
    await expect(access(replay.directory)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(service.workspaceSession(replay.workspaceHandle)).rejects.toThrow(
      'Workspace Session is not open',
    )
    expect((await service.readProjectManifest(projectRoot)).workspaces).toHaveLength(1)

    const orphanKey = 'b'.repeat(64)
    const orphan = await service.deriveCalibrationReplay(
      created.workspaceHandle,
      orphanKey,
    )
    await service.closeWorkspace({ workspaceHandle: orphan.workspaceHandle })
    const reopenedService = createService(wrapper)
    services.push(reopenedService)
    const reopened = await reopenedService.openWorkspace({ directory: workspaceRoot })
    await reopenedService.releaseCalibrationReplay(reopened.workspaceHandle, orphanKey)
    await expect(access(orphan.directory)).rejects.toMatchObject({ code: 'ENOENT' })

    const sameNameKey = 'c'.repeat(64)
    const sameName = await service.deriveWorkspace({
      commandId: randomUUID(),
      directory: workspaceRoot,
      resetFromStep: '',
      targetDirectory: join(projectRoot, `calibration-${sameNameKey}`),
      workspaceHandle: created.workspaceHandle,
    })
    await expect(
      service.releaseCalibrationReplay(created.workspaceHandle, sameNameKey),
    ).rejects.toThrow('Workspace was not created by this calibration replay')
    await expect(access(sameName.directory)).resolves.toBeUndefined()
    await service.closeWorkspace({ workspaceHandle: sameName.workspaceHandle })
    await service.mutateProjectManifest(projectRoot, {
      deleteDirectory: true,
      type: 'delete-workspace',
      workspaceId: sameName.workspaceId!,
    })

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

    const updateConfiguration = (parameters: Record<string, unknown>) =>
      service.updateWorkspaceConfiguration({
        commandId: randomUUID(),
        configuration: { design: {}, parameters, pdk: {} },
        expectedWorkspaceRevision: refreshedRevision,
        workspaceHandle: created.workspaceHandle,
      })
    await expect(updateConfiguration({ 'design.frequency_mhz': 125 })).rejects.toThrow(
      'fixed at 100 MHz by primary_clocks',
    )
    const updated = await updateConfiguration({ 'flow.run_analysis': false })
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
        (parameter) => parameter.param === 'flow.run_analysis',
      )?.value,
    ).toBe(false)

    const configuration = await service.readWorkspaceConfiguration(workspaceRoot)
    const managedRefresh = await service.updateWorkspace({
      commandId: randomUUID(),
      expectedWorkspaceRevision: updatedRevision,
      workspaceBindings: configuration.workspaceBindings,
      workspaceHandle: created.workspaceHandle,
      workspaceSpec: {
        ...request.workspaceSpec,
        inputs: configuration.workspaceSpec.inputs,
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

    const forked = await service.deriveWorkspace({
      directory: workspaceRoot,
      targetDirectory: join(projectRoot, 'reviewed-rerun'),
      resetFromStep: 'synthesis',
      workspaceHandle: created.workspaceHandle,
    })
    const original = await service.workspaceSnapshot({
      workspaceHandle: created.workspaceHandle,
    })
    const fork = await service.workspaceSnapshot({
      workspaceHandle: forked.workspaceHandle,
    })
    expect(original.flow.steps[0]?.state).toBe('Success')
    expect(fork.flow.steps[0]?.state).toBe('Unstart')
    await service.closeWorkspace({ workspaceHandle: forked.workspaceHandle })
    await service.mutateProjectManifest(projectRoot, {
      deleteDirectory: true,
      type: 'delete-workspace',
      workspaceId: 'reviewed-rerun',
    })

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

    await service.withAgentWorkspaceSession(created.workspaceHandle, async () => {})
    await service.closeWorkspace({ workspaceHandle: created.workspaceHandle })
    const rebound = await service.withAgentWorkspaceSession(
      created.workspaceHandle,
      async (opened) => {
        await expect(
          service.workspaceSession(opened.workspaceHandle),
        ).resolves.toMatchObject({
          workspaceId: created.workspaceId,
        })
        return opened
      },
    )
    expect(rebound.workspaceId).toBe(created.workspaceId)
    expect(rebound.workspaceHandle).not.toBe(created.workspaceHandle)
    await expect(service.workspaceSession(rebound.workspaceHandle)).rejects.toThrow(
      'Workspace Session is not open',
    )
    await service.shutdown()

    const restarted = createService(wrapper)
    services.push(restarted)
    expect(await restarted.openWorkspace({ directory: workspaceRoot })).toMatchObject({
      directory: workspaceRoot,
      workspaceId: 'ws_0001',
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
