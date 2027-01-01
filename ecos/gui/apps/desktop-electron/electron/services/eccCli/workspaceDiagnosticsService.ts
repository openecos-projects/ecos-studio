import { diagnosticInput, repairInput, repairParameters } from './workspaceRepairInput'
import { acceptsRepair, readTuningCatalog } from './tuningCatalog'
import { readConfiguredFloorplan } from '../aiRunner/eccExecutionAdapter'
import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import {
  parseWorkspaceCheckPayload,
  parseWorkspaceRepairPayload,
  type WorkspaceRepairResult,
  type WorkspaceDiagnosticInput,
  parseProjectDoctorRecords,
  type ProjectDoctorResult,
  type WorkspaceDiagnosticsApi,
} from '@ecos-studio/shared'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'
import { shellQuote } from '../cliInstallerArtifacts'
import { plainRecords } from './plainRecords'
import { assertActiveWorkspace, readProjectManifest } from './persistedState'
import { isPathWithinRoot } from '../pathScope'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((x) => typeof x === 'string')
}

function absolute(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0'))
    throw new Error('Expected an absolute path.')
  return value
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

type Input<K extends keyof WorkspaceDiagnosticsApi> = Parameters<
  WorkspaceDiagnosticsApi[K]
>[0]

export class WorkspaceDiagnosticsService implements WorkspaceDiagnosticsApi {
  constructor(
    private readonly cli: Pick<EccCliProcess, 'run'>,
    private readonly authorizeRoot: (path: string) => Promise<string>,
    private readonly selectBundlePath?: (
      filename: string,
    ) => Promise<{ canceled: boolean; filePath?: string }>,
  ) {}

  private async workspace(input: WorkspaceDiagnosticInput) {
    const project = await this.authorizeRoot(absolute(input?.projectPath))
    const path = await realpath(absolute(input.workspacePath))
    if (!isPathWithinRoot(path, project))
      throw new Error('Workspace is outside the project.')
    const manifest = await readProjectManifest(project)
    const entry = manifest.workspaces.find(
      (ws) =>
        resolve(project, ws.workspace_path) === path &&
        (input.workspaceId === undefined || input.workspaceId === ws.workspace_id),
    )
    if (
      !entry ||
      !/^[\w][\w.-]*$/.test(entry.workspace_id) ||
      manifest.workspaces.some(
        (other) =>
          other !== entry &&
          (other.workspace_id === entry.workspace_id ||
            resolve(project, other.workspace_path) === path),
      )
    )
      throw new Error('Workspace is not registered at this path.')
    return { project, path, entry, fixedFrame: Boolean(manifest.mpc) }
  }

  previewWorkspaceRepair(input: Input<'previewWorkspaceRepair'>) {
    return this.repair(input, 'dry_run')
  }
  applyWorkspaceRepair(input: Input<'applyWorkspaceRepair'>) {
    return this.repair(input, 'apply')
  }
  private async repair(
    raw: Input<'applyWorkspaceRepair'>,
    mode: 'apply' | 'dry_run',
  ): Promise<WorkspaceRepairResult> {
    const input = repairInput(raw)
    const { project, path, entry, fixedFrame } = await this.workspace(input)
    if (mode === 'apply') await assertActiveWorkspace(path)
    const changes = repairParameters(input)
    if (changes.some(([key]) => key.split(':').at(-1) === 'floorplan.core_util')) {
      if (fixedFrame) throw Error('Fixed MPC frame cannot expand for utilization rescue.')
      const settings = await readConfiguredFloorplan(project, entry.workspace_id)
      if (settings.fixedOutline)
        throw Error('Fixed die outline cannot expand for utilization rescue.')
    }
    if (input.targetWorkspace === entry.workspace_id)
      throw new Error('Target matches source workspace.')
    // Apply can follow preview after an ECC upgrade. Never trust stale action metadata.
    if (
      changes.length &&
      !acceptsRepair(await readTuningCatalog(this.cli, project), changes)
    )
      throw Error('This repair parameter is not supported by the current tool.')
    const args = [
      'workspace',
      'repair',
      entry.workspace_id,
      '--project',
      project,
      '--action',
      input.action,
    ]
    if (input.params) args.push('--params', JSON.stringify(input.params))
    if (mode === 'apply' && input.expectedFingerprint)
      args.push('--expected-fingerprint', input.expectedFingerprint)
    if (input.targetWorkspace) args.push('--target-workspace', input.targetWorkspace)
    args.push(mode === 'apply' ? '--apply' : '--dry-run', '--json')
    try {
      const data = await this.payload(args, 45000)
      // A busy project can reject the request before ECC can read workspace state.
      if (
        isRecord(data) &&
        data.schema_version === 1 &&
        data.status === 'rejected' &&
        data.action === input.action &&
        data.mode === undefined &&
        typeof data.error === 'string'
      ) {
        return {
          availability: 'available',
          mode,
          status: 'rejected',
          action: input.action,
          tier: 'guided',
          project,
          workspace: path,
          changes: [],
          invalidates_steps: [],
          warnings: [],
          reason: typeof data.reason === 'string' ? data.reason : data.error,
        }
      }
      const result = parseWorkspaceRepairPayload(data)
      const expectedTargets = input.targetWorkspace
        ? [input.targetWorkspace, resolve(project, input.targetWorkspace)]
        : [undefined, path, entry.workspace_id]
      if (
        result?.availability !== 'available' ||
        result.action !== input.action ||
        result.mode !== mode ||
        result.project !== project ||
        ![path, entry.workspace_id].includes(result.workspace) ||
        ((result.status === 'planned' ||
          result.status === 'applied' ||
          result.target_workspace) &&
          !expectedTargets.includes(result.target_workspace))
      )
        throw new Error('Invalid ECC repair response.')
      return result
    } catch (e) {
      return {
        availability: 'unavailable',
        cli_command: [
          'ecc diagnose --project',
          shellQuote(project),
          '--workspace',
          shellQuote(entry.workspace_id),
          '--json',
        ].join(' '),
        changes: [],
        invalidates_steps: [],
        warnings: [],
        reason: reason(e),
      }
    }
  }

  async exportDiagnosticBundle(input: Input<'exportDiagnosticBundle'>) {
    const { project, entry } = await this.workspace(diagnosticInput(input))
    try {
      if (!this.selectBundlePath) throw new Error('Save dialog unavailable.')
      const { canceled, filePath } = await this.selectBundlePath(
        'ecc-diagnostic-' + entry.workspace_id + '.json',
      )
      if (canceled || !filePath) return { exported: false, cancelled: true }
      await this.cli
        .run(
          [
            'diagnose',
            '--project',
            project,
            '--workspace',
            entry.workspace_id,
            '--bundle',
            absolute(filePath),
            '--json',
          ],
          { timeoutMs: 45000 },
        )
        .catch((error) => {
          // ECC writes the requested bundle before reporting a blocked flow with exit 6.
          if (!(error instanceof EccCliCommandError) || error.exitCode !== 6) throw error
          const report: unknown = JSON.parse(error.stdout)
          if (!isRecord(report) || !['failed', 'blocked'].includes(String(report.status)))
            throw error
        })
      return { exported: true, path: filePath }
    } catch (e) {
      return { exported: false, reason: reason(e) }
    }
  }
  async checkWorkspaceReadiness(input: Input<'checkWorkspaceReadiness'>) {
    const { project, path, entry } = await this.workspace(input)
    const mode = input.mode === undefined ? 'fast' : input.mode
    if (mode !== 'fast' && mode !== 'deep')
      throw new Error('Invalid workspace check mode.')
    try {
      const data = await this.payload(
        [
          'workspace',
          'check',
          entry.workspace_id,
          '--project',
          project,
          '--mode',
          mode,
          '--json',
        ],
        mode === 'fast' ? 15000 : 45000,
      )
      const result = parseWorkspaceCheckPayload(data)
      if (
        !result ||
        result.mode !== mode ||
        !isRecord(data) ||
        data.project !== project ||
        data.workspace !== path ||
        data.workspace_id !== entry.workspace_id
      )
        throw new Error('Invalid ECC workspace check response.')
      return result
    } catch (e) {
      return {
        availability: 'unavailable' as const,
        checks: [],
        diagnostics: [],
        reason: reason(e),
      }
    }
  }

  inspectProjectDoctor(input: Input<'inspectProjectDoctor'>) {
    return this.doctor(input?.projectPath)
  }

  repairProjectDoctor(input: Input<'repairProjectDoctor'>) {
    if (input?.action !== 'fix' && input?.action !== 'reconcile')
      throw new Error('Invalid project repair action.')
    return this.doctor(input.projectPath, input.action)
  }

  private async doctor(
    path: string,
    action?: 'fix' | 'reconcile',
  ): Promise<ProjectDoctorResult> {
    const project = await this.authorizeRoot(absolute(path))
    try {
      if (action === 'reconcile') {
        const records = await this.payload(
          ['project', 'reconcile', '--project', project, '--json'],
          45000,
        )
        const head: unknown = Array.isArray(records) && records.length === 1 && records[0]
        if (
          !isRecord(head) ||
          head.project !== 'reconcile' ||
          typeof head.status !== 'string' ||
          !['failed', 'busy', 'repaired', 'consistent'].includes(head.status) ||
          !stringArray(head.repairs) ||
          !stringArray(head.busy) ||
          !stringArray(head.errors)
        )
          throw new Error('Invalid ECC reconcile response.')
        return {
          availability: 'checked',
          status:
            head.status === 'repaired'
              ? 'fixed'
              : head.status === 'consistent'
                ? 'ok'
                : 'failed',
          checked: 0,
          inconsistent: 0,
          findings: [],
          reconcile: { repairs: head.repairs, busy: head.busy, errors: head.errors },
        }
      }
      const records = await this.payload(
        [
          'project',
          'doctor',
          '--project',
          project,
          ...(action ? ['--fix'] : []),
          '--json',
        ],
        45000,
      )
      const result = parseProjectDoctorRecords(records)
      if (!result) throw new Error('Invalid ECC doctor response.')
      return result
    } catch (e) {
      return {
        availability: 'unavailable',
        findings: [],
        checked: 0,
        inconsistent: 0,
        reason: reason(e),
      }
    }
  }

  private async payload(args: string[], timeoutMs: number): Promise<unknown> {
    try {
      return JSON.parse(await this.output(args, timeoutMs))
    } catch (error) {
      // Pinned ECC exposes doctor/reconcile as plain records only. A usage
      // rejection occurs before the handler runs, including for --fix.
      if (
        args[0] !== 'project' ||
        !(error instanceof EccCliCommandError) ||
        error.exitCode !== 2 ||
        !/No such option:\s*--json\b/i.test(error.stderr + ' ' + error.stdout)
      )
        throw error
      const output = await this.output([...args.slice(0, -1), '--plain'], timeoutMs)
      return plainRecords(output).map((row) => {
        for (const key of ['checked', 'fixed', 'inconsistent']) {
          const value = row[key]
          if (typeof value === 'string' && /^\d+$/.test(value)) row[key] = Number(value)
        }
        if (row.project === 'reconcile') {
          for (const key of ['repairs', 'busy', 'errors']) {
            if (typeof row[key] === 'string') row[key] = JSON.parse(row[key])
          }
        }
        return row
      })
    }
  }

  private async output(args: string[], timeoutMs: number): Promise<string> {
    let stdout: string
    try {
      stdout = (await this.cli.run(args, { timeoutMs })).stdout
    } catch (e) {
      if (
        !(e instanceof EccCliCommandError) ||
        !(
          e.exitCode === 1 ||
          (['repair', 'reconcile'].includes(args[1] ?? '') && e.exitCode === 20)
        )
      )
        throw e
      stdout = e.stdout
    }
    return stdout
  }
}
