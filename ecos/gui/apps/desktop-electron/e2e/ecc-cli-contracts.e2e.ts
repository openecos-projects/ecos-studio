import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { inspectClockConstraint } from '../../renderer/src/components/workbench-v2/clockInspector'
import { StudioSourcesService } from '../electron/services/studioSourcesService'
import { terminalState } from '../electron/services/eccCli/operationOutcome'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveOutDir } from './support/launch'
import {
  applyManualMacroIncompleteState,
  createSeededBackendWorkspace,
} from './support/p0Fixtures'

describe.sequential('Electron real ECC CLI contracts', () => {
  let seed: Awaited<ReturnType<typeof createSeededBackendWorkspace>>
  beforeAll(async () => {
    const outDir = await resolveOutDir('ecc-cli-contracts')
    vi.stubEnv('TMPDIR', outDir)
    seed = await createSeededBackendWorkspace({ outDir, validate: true })
  })
  afterAll(async () => {
    await seed?.cleanup()
    vi.unstubAllEnvs()
  })
  it('creates, validates and opens a GCD backend workspace', async () => {
    expect(seed.project.workspaces).toEqual([])
    expect(seed.validation?.plan?.steps).toEqual(
      expect.arrayContaining(['synthesis', 'macro_placement', 'harden']),
    )
    expect(seed.validation?.availability).toBe('checked')
    expect(seed.validation?.issues.filter((issue) => issue.severity === 'error')).toEqual(
      [],
    )
    const snapshot = await seed.service.workspaceSnapshot(seed.workspace)
    expect(snapshot.directory).toBe(seed.workspaceDir)
    expect(snapshot.flow.steps.map((step) => step.name)).toContain('macro_placement')
  })

  const paramsText = () => readFile(join(seed.workspaceDir, 'home/params.toml'), 'utf8')
  const revision = async () =>
    (await seed.service.engineeringSnapshot(seed.workspace)).workspaceRevision
  it('validates the timing input and projects the primary clock into the workspace', async () => {
    const source = await new StudioSourcesService(true).readFile(
      seed.projectRoot,
      'constraints/design.sdc',
    )
    const clock = parse(source.content).primary_clocks
    expect(
      inspectClockConstraint([{ file: source.relativePath, content: source.content }])
        ?.periodNs,
    ).toBe(10)
    expect(
      (await seed.service.workspaceSnapshot(seed.workspace)).parameters.sdc,
    ).toMatchObject({ primary_clocks: clock })
  })
  it('round trips floorplan and manual macro parameters and rejects invalid values', async () => {
    const update = async (parameters: Record<string, unknown>) =>
      seed.service.updateWorkspaceConfiguration({
        workspaceHandle: seed.workspace.workspaceHandle,
        expectedWorkspaceRevision: await revision(),
        commandId: randomUUID(),
        configuration: { design: {}, pdk: {}, parameters },
      })
    await update({ 'macro.manual_placement': true, 'floorplan.core_util': 0.53 })
    const expected = { core: { utilitization: 0.53 }, macro: { manual_placement: true } }
    expect(parse(await paramsText()).params).toMatchObject(expected)
    expect(
      (await seed.service.workspaceSnapshot(seed.workspace)).parameters,
    ).toMatchObject(expected)
    const before = await paramsText()
    await expect(update({ 'floorplan.core_util': 'nonsense' })).rejects.toMatchObject({
      name: 'EccCliCommandError',
      code: expect.any(String),
    })
    expect(await paramsText()).toBe(before)
  })
  it('imports placements at the interrupted manual gate and prepares macro_placement to resume', async () => {
    const { service, workspace, workspaceDir } = seed
    await applyManualMacroIncompleteState(workspaceDir, { service })
    const before = await service.workspaceSnapshot(workspace)
    expect(terminalState(before.flow, false)).toBe('interrupted')
    expect(before.flow.steps.find((s) => s.name === 'macro_placement')).toMatchObject({
      state: 'Incomplete',
      checklistFailedItems: ['manual.macro.placement.required'],
    })
    const submit = async (tcl: string) =>
      service.importMacroPlacements({
        workspaceHandle: workspace.workspaceHandle,
        commandId: randomUUID(),
        expectedWorkspaceRevision: await revision(),
        tcl,
      })
    const lines = ['placeInstance u_ram_0 10 20 R0', 'placeInstance u_ram_1 24.5 15 MY']
    await submit(lines.join('\n'))
    const after = await paramsText()
    expect(parse(after).params).toMatchObject({
      macro: {
        placements: [
          { instance: 'u_ram_0', x: 10, y: 20, orientation: 'R0' },
          { instance: 'u_ram_1', x: 24.5, y: 15, orientation: 'MY' },
        ],
      },
    })
    const tcl = await readFile(join(workspaceDir, 'config/macro_location.tcl'), 'utf8')
    for (const line of lines) expect(tcl).toContain(line)
    const updated = await service.workspaceSnapshot(workspace)
    expect(updated.flow.steps.find((s) => s.name === 'macro_placement')?.state).toBe(
      'Unstart',
    )
    await expect(submit('placeInstance u_ram_0 1 2 BAD')).rejects.toMatchObject({
      name: 'EccCliCommandError',
      code: 'invalid_value',
      exitCode: 1,
    })
    expect(await paramsText()).toBe(after)
  })
  it('derives a registered workspace with inherited floorplan parameters', async () => {
    const { request, service, workspace, projectRoot } = seed
    await service.updateWorkspaceConfiguration({
      workspaceHandle: workspace.workspaceHandle,
      expectedWorkspaceRevision: await revision(),
      commandId: randomUUID(),
      configuration: { design: {}, pdk: {}, parameters: { 'floorplan.core_util': 0.57 } },
    })
    const targetDirectory = join(projectRoot, 'ws_fork')
    const fork = await service.createWorkspace({
      ...request,
      targetDirectory,
      commandId: randomUUID(),
      deriveFrom: { workspaceId: 'ws_baseline' },
    })
    expect(fork.directory).toBe(targetDirectory)
    expect((await service.loadProjectManifest(projectRoot)).workspaces).toContainEqual(
      expect.objectContaining({
        workspace_id: 'ws_fork',
        source_workspace_id: workspace.workspaceId,
      }),
    )
    expect(
      parse(await readFile(join(targetDirectory, 'home/params.toml'), 'utf8')).params,
    ).toMatchObject({ core: { utilitization: 0.57 } })
  })
  it.each(['resume', 'only-force', 'from'] as const)(
    'starts a registered %s operation and cancels it',
    async (mode) => {
      const { workspace, service } = seed
      const request = {
        workspaceHandle: workspace.workspaceHandle,
        expectedWorkspaceRevision: await revision(),
        idempotencyKey: randomUUID(),
        rerun: mode !== 'resume',
      }
      const op =
        mode === 'only-force'
          ? await service.startStepOperation({ ...request, step: 'synthesis' })
          : await service.startFlowOperation(request)
      const key = {
        workspaceHandle: workspace.workspaceHandle,
        operationId: op.operationId,
      }
      try {
        const manifest = JSON.parse(
          await readFile(join(seed.projectRoot, 'project.json'), 'utf8'),
        )
        const registered = manifest.runtime_processes.ws_baseline
        expect(registered.run_id).toBe(op.operationId)
        const argv = (
          await readFile('/proc/' + registered.pid + '/cmdline', 'utf8')
        ).split('\0')
        if (mode === 'only-force') {
          expect(argv[argv.indexOf('--only') + 1]).toBe('synthesis')
          expect(argv).toContain('--force')
        } else if (mode === 'from') {
          expect(argv[argv.indexOf('--from') + 1]).toBe('synthesis')
        } else {
          expect(argv).not.toContain('--only')
          expect(argv).not.toContain('--from')
        }
      } finally {
        await service.cancelOperation(key)
      }
      expect((await service.waitForOperation(key)).state).toBe('cancelled')
    },
    20000,
  )
  it('resets the workspace for another run', async () => {
    const prev = await revision()
    const reset = await seed.service.resetFlow({
      workspaceHandle: seed.workspace.workspaceHandle,
      expectedWorkspaceRevision: prev,
    })
    expect(reset.workspaceRevision).toBeGreaterThan(prev)
  })
})
