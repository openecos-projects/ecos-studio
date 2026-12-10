import type {
  EccLayoutEditPatch,
  EccLayoutEditResetRequest,
  EccLayoutEditVerifyResult,
} from '@ecos-studio/shared'
import { EccCliCommandError, type EccCliProcess } from './cliProcess'

export function assertLayoutWireStep(step: unknown): asserts step is string {
  if (step !== 'post_floorplan' && step !== 'routing' && step !== 'filler') {
    throw new Error('Layout wire edits require post_floorplan, routing, or filler.')
  }
}

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export async function runLayoutEdit(
  cli: Pick<EccCliProcess, 'run'>,
  session: { projectRoot: string; workspaceId: string },
  step: string,
  action: 'apply' | 'reset' | 'verify',
  patch?: EccLayoutEditPatch,
  mutation?: EccLayoutEditResetRequest,
) {
  assertLayoutWireStep(step)
  if (
    action !== 'reset' &&
    (patch?.schema_version !== 1 ||
      !Array.isArray(patch.ops) ||
      (patch.units !== 'dbu' && patch.units !== 'um') ||
      (patch.step !== undefined && patch.step !== step))
  ) {
    throw new Error('Invalid layout edit patch.')
  }
  if (
    mutation &&
    (!Number.isSafeInteger(mutation.expectedWorkspaceRevision) ||
      mutation.expectedWorkspaceRevision < 0 ||
      typeof mutation.commandId !== 'string' ||
      !mutation.commandId.trim())
  ) {
    throw new Error(
      'A layout mutation requires a command ID and expected workspace revision.',
    )
  }
  const args = [
    'edit',
    action,
    ...(patch ? ['-'] : []),
    '--project',
    session.projectRoot,
    '--workspace',
    session.workspaceId,
    '--step',
    step,
    ...(action === 'apply' ? ['--commit-step-output'] : []),
    ...(mutation
      ? [
          '--expected-revision',
          String(mutation.expectedWorkspaceRevision),
          '--command-id',
          mutation.commandId,
          '--no-wait',
        ]
      : []),
    '--json',
  ]
  let stdout: string
  try {
    const response = await cli.run(args, {
      cwd: session.projectRoot,
      ...(patch ? { stdin: JSON.stringify(patch) } : {}),
    })
    stdout = response.stdout
  } catch (error) {
    // Geometry rejection carries the same diagnostics as a successful dry run.
    // Preserve busy and revision-conflict failures as command errors.
    if (!(error instanceof EccCliCommandError) || error.exitCode !== 1 || !patch)
      throw error
    let rejected: unknown
    try {
      rejected = parseReceipt(error.stdout)
    } catch {
      throw error
    }
    if (
      !object(rejected) ||
      rejected.ok !== false ||
      !Array.isArray(rejected.diagnostics)
    )
      throw error
    return rejected
  }
  const record = parseReceipt(stdout)
  if (!object(record) || record.kind === 'error')
    throw new Error('Invalid ECC layout edit receipt.')
  return record
}

export function verificationReceipt(
  record: Record<string, unknown>,
): EccLayoutEditVerifyResult {
  if (
    !Array.isArray(record.diagnostics) ||
    !record.diagnostics.every(
      (item) =>
        object(item) &&
        (item.severity === 'warning' || item.severity === 'error') &&
        typeof item.message === 'string' &&
        typeof item.code === 'string',
    ) ||
    !object(record.summary) ||
    !Object.values(record.summary).every(
      (value) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0,
    )
  ) {
    throw new Error('Invalid diagnostics or summary in ECC layout edit receipt.')
  }
  return {
    ok: record.ok !== false && !record.diagnostics.some((d) => d.severity === 'error'),
    diagnostics: record.diagnostics,
    summary: record.summary,
  }
}

function parseReceipt(stdout: string): unknown {
  const parsed: unknown = JSON.parse(stdout)
  return Array.isArray(parsed) && parsed.length === 1 ? parsed[0] : parsed
}
