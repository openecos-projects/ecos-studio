import { basename, dirname } from 'node:path'
import {
  type EccLayoutEditApplyRequest,
  type EccLayoutEditApplyResult,
  type EccLayoutEditPatch,
  type EccLayoutEditVerifyRequest,
  type EccLayoutEditVerifyResult,
} from '@ecos-studio/shared'
import {
  chipViewerEccStepId,
  chipViewerStepsMatch,
  resolveChipViewerEditDomain,
} from './chipViewerEditDomain'

export interface WireEditRuntime {
  applyLayoutWireEdits?(
    request: EccLayoutEditApplyRequest,
  ): Promise<EccLayoutEditApplyResult>
  verifyLayoutWireEdits?(
    request: EccLayoutEditVerifyRequest,
  ): Promise<EccLayoutEditVerifyResult>
}

export interface NativeSessionControlCommand {
  action: 'discard' | 'save' | 'verify'
  command_id: string | number
  edit_kind?: 'wire' | 'macro'
  patch?: EccLayoutEditPatch
}

export function parseNativeSessionControlCommand(
  raw: string,
): NativeSessionControlCommand {
  const value: unknown = JSON.parse(raw)
  if (
    !value ||
    typeof value !== 'object' ||
    !('action' in value) ||
    (value.action !== 'save' && value.action !== 'discard' && value.action !== 'verify')
  ) {
    throw new Error('Invalid session control action')
  }
  if (
    !('command_id' in value) ||
    !(
      (typeof value.command_id === 'number' && Number.isSafeInteger(value.command_id)) ||
      (typeof value.command_id === 'string' &&
        /^[a-zA-Z0-9_-]{1,128}$/.test(value.command_id))
    )
  ) {
    throw new Error('invalid native edit command field: command_id')
  }
  if ('edit_kind' in value && value.edit_kind !== 'wire' && value.edit_kind !== 'macro')
    throw new Error('Unknown edit kind')
  // ECC validates individual operation arguments against the live design.
  return value as NativeSessionControlCommand
}

interface WireContext {
  bridgeId: string
  workspaceHandle: string
  workspaceRevision: number
  geometryManifestPath: string
  step: string
  dirty: boolean
}

export async function handleWireControl(
  command: NativeSessionControlCommand,
  context: WireContext,
  runtime: WireEditRuntime,
  notifyCommitted: () => void,
): Promise<Record<string, unknown>> {
  const domain = resolveChipViewerEditDomain(context.step)
  if (domain !== 'routing' && domain !== 'pdn')
    throw new Error('Wire editing is unavailable for this step')
  const { action, command_id, patch } = command
  const reply = { action, command_id }
  if (action === 'discard') {
    context.dirty = false
    return { ...reply, accepted: true, dirty: false, message: 'Discarded wire edits' }
  }
  const step = chipViewerEccStepId(context.step)
  const sessionStepDirectory = context.geometryManifestPath
    ? basename(dirname(dirname(dirname(context.geometryManifestPath))))
    : undefined
  if (
    !patch ||
    patch.schema_version !== 1 ||
    !['dbu', 'um'].includes(patch.units) ||
    !Array.isArray(patch.ops)
  )
    throw new Error('Expected a version 1 layout edit patch')
  if (
    patch.step !== undefined &&
    (!chipViewerStepsMatch(context.step, patch.step, sessionStepDirectory) ||
      chipViewerEccStepId(patch.step) !== step)
  )
    throw new Error('Patch step does not match the open snapshot')
  if (
    !patch.ops.every(
      (op) =>
        op && (op.domain === 'pdn' || (domain === 'routing' && op.domain === 'net')),
    )
  )
    throw new Error('domain_not_allowed_for_step')
  const request = {
    workspaceHandle: context.workspaceHandle,
    step,
    patch: patch.step === undefined || patch.step === step ? patch : { ...patch, step },
  }
  if (action === 'verify') {
    if (!runtime.verifyLayoutWireEdits)
      throw new Error('Wire verification is unavailable')
    const { ok, diagnostics, summary } = await runtime.verifyLayoutWireEdits(request)
    return {
      ...reply,
      accepted: ok,
      diagnostics,
      summary,
      message: ok ? 'Verified wire edits' : 'Wire verification failed',
    }
  }
  if (!runtime.applyLayoutWireEdits) throw new Error('Wire editing is unavailable')
  const result = await runtime.applyLayoutWireEdits({
    ...request,
    commandId: context.bridgeId + ':' + command_id,
    expectedWorkspaceRevision: context.workspaceRevision,
  })
  const { diagnostics, summary } = result
  if (!result.ok)
    return {
      ...reply,
      accepted: false,
      diagnostics,
      summary,
      message: 'Wire edits were rejected',
    }
  context.workspaceRevision = result.workspace_revision
  // The viewer can reload its authorized snapshot directly after ECC republishes it.
  // Retain the original path, including when the workspace was opened through an alias.
  context.dirty = false
  notifyCommitted()
  return {
    ...reply,
    accepted: true,
    dirty: false,
    diagnostics,
    summary,
    message: 'Saved ' + result.applied_count + ' wire/via edits',
    workspace_revision: context.workspaceRevision,
    geometry_manifest_path: context.geometryManifestPath,
  }
}
