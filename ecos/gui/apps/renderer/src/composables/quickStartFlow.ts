import { useI18n } from '@/i18n'
import type {
  DesktopApi,
  EccFlowStep,
  EccRuntimeOperation,
  EccRuntimeProtocolEvent,
} from '@ecos-studio/shared'

const { t } = useI18n()

export interface QuickStartFlowResult {
  workspacePath: string
  operationId: string
  state: 'succeeded' | 'failed' | 'cancelled'
  error?: string
}

export interface QuickStartOperation {
  workspaceHandle: string
  operationId: string
  workspacePath: string
}

export class QuickStartUnsettledFlowError extends Error {
  constructor(
    message: string,
    readonly operation: QuickStartOperation,
  ) {
    super(message)
    this.name = 'QuickStartUnsettledFlowError'
  }
}

async function cancelQuickStartOperation(
  api: DesktopApi,
  workspaceHandle: string,
  operationId: string,
): Promise<void> {
  const result = await api.productCommands.execute({
    command: 'workspace.cancel',
    payload: { workspaceHandle, operationId },
  })
  if (!('accepted' in result) || !result.accepted || result.operationId !== operationId) {
    throw new Error(t('quickStartCancelNotAccepted'))
  }
}

async function waitForQuickStartTerminal(
  runtime: NonNullable<DesktopApi['ecc']['runtime']>,
  operation: QuickStartOperation,
): Promise<QuickStartFlowResult> {
  const { workspaceHandle, operationId, workspacePath } = operation
  try {
    const terminal = await runtime.waitForOperation({ workspaceHandle, operationId })
    if (
      terminal.operationId !== operationId ||
      (terminal.state !== 'succeeded' &&
        terminal.state !== 'failed' &&
        terminal.state !== 'cancelled')
    ) {
      throw new Error(t('missingTerminalExecution'))
    }
    return {
      workspacePath,
      operationId,
      state: terminal.state,
      ...(terminal.error?.message ? { error: terminal.error.message } : {}),
    }
  } catch (error) {
    throw new QuickStartUnsettledFlowError(
      error instanceof Error ? error.message : String(error),
      operation,
    )
  }
}

export async function retryQuickStartStop(
  api: DesktopApi,
  operation: QuickStartOperation,
): Promise<QuickStartFlowResult> {
  const runtime = api.ecc.runtime
  if (!runtime) throw new Error(t('eccRuntimeApiUnavailable'))
  const cancellationError = await cancelQuickStartOperation(
    api,
    operation.workspaceHandle,
    operation.operationId,
  ).catch((error: unknown) => error)
  // ECC may already have finished by the time cancellation is retried.
  return await waitForQuickStartTerminal(runtime, operation).catch((error: unknown) => {
    throw cancellationError ?? error
  })
}

// Keyed by the shared ECC flow catalog so a catalog change fails typecheck
// here instead of silently losing a step's narration.
const STAGES = {
  Synthesis: true,
  lec: true,
  preFloorplan: true,
  macroPlacement: true,
  postFloorplan: true,
  preplace: true,
  place: true,
  diff_sizing: true,
  CTS: true,
  legalization: true,
  'Timing optimization': true,
  route: true,
  filler: true,
  lvs: true,
  drc: true,
  antennaCheck: true,
  postRouteLec: true,
  RCX: true,
  sta: true,
  powerAnalysis: true,
  emir: true,
  Harden: true,
} satisfies Record<EccFlowStep, true>

function protocolSourceType(event: EccRuntimeProtocolEvent): string {
  const sourceType = event.event.payload.sourceType
  return typeof sourceType === 'string' ? sourceType : event.event.type
}

function stageNarration(event: EccRuntimeProtocolEvent): string | null {
  const step = event.event.payload.step
  if (typeof step !== 'string' || !step) return null
  const knownStep = Object.prototype.hasOwnProperty.call(STAGES, step)
    ? (step as EccFlowStep)
    : null
  const label = knownStep
    ? t('stageLabel', { step, label: t(`stage.${knownStep}.label`) })
    : step
  const sourceType = protocolSourceType(event)
  if (sourceType === 'step.started') {
    return knownStep
      ? t('stageRunningWithDescription', {
          label,
          description: t(`stage.${knownStep}.description`),
        })
      : t('stageRunning', { label })
  }
  if (sourceType !== 'step.completed') return null
  const state = String(event.event.payload.state).toLowerCase()
  if (state === 'skipped') return t('stageSkipped', { label })
  return t(state === 'success' ? 'stageSucceeded' : 'stageFailed', { label })
}

export async function runQuickStartFlow(options: {
  api: DesktopApi
  workspaceHandle: string
  workspacePath: string
  start: () => Promise<EccRuntimeOperation | null>
  onStarted: (operation: EccRuntimeOperation) => Promise<void>
  narrate: (message: string) => void
  signal?: AbortSignal
  registerStop?: (stop: () => Promise<void>) => void
}): Promise<QuickStartFlowResult> {
  const { api, workspaceHandle, workspacePath, narrate } = options
  const runtime = api.ecc.runtime
  if (!runtime) throw new Error(t('eccRuntimeApiUnavailable'))
  options.signal?.throwIfAborted()
  const normalizedPath = (path: string) => path.replace(/\\/g, '/').replace(/\/+$/, '')
  let operationId = ''
  const earlyEvents: EccRuntimeProtocolEvent[] = []
  const seen = new Set<string>()
  const requestCancel = () => cancelQuickStartOperation(api, workspaceHandle, operationId)
  const cancelOnAbort = () => {
    void requestCancel().catch((error: unknown) => {
      narrate(
        t('stageCancelFailed', {
          error: error instanceof Error ? error.message : String(error),
        }),
      )
    })
  }
  const report = (event: EccRuntimeProtocolEvent) => {
    if (event.event.operationId !== operationId) return
    const key = `${event.event.runtimeInstanceId ?? ''}:${event.event.eventId}`
    if (seen.has(key)) return
    seen.add(key)
    const message = stageNarration(event)
    if (message) narrate(message)
  }
  // Subscribe before launch: a fast stage can finish before startFlow returns.
  const unsubscribe = api.runtime.events.onEvent((event) => {
    if (event.designTool !== 'backend' || event.type !== 'runtime.protocol') return
    if (
      !event.workspaceDirectory ||
      normalizedPath(event.workspaceDirectory) !== normalizedPath(workspacePath)
    )
      return
    const sourceType = protocolSourceType(event)
    if (sourceType !== 'step.started' && sourceType !== 'step.completed') return
    if (operationId) report(event)
    else earlyEvents.push(event)
  })
  try {
    const launch = options.start()
    options.registerStop?.(async () => {
      if (await launch) await requestCancel()
    })
    const operation = await launch
    if (!operation) throw new Error(t('runAllDidNotStart'))
    operationId = operation.operationId
    earlyEvents.forEach(report)
    earlyEvents.length = 0
    options.signal?.addEventListener('abort', cancelOnAbort, { once: true })
    if (options.signal?.aborted) cancelOnAbort()
    void (async () => {
      try {
        await options.onStarted(operation)
      } catch (error) {
        console.warn('Quick Start could not write the running flow receipt.', error)
      }
    })()
    return await waitForQuickStartTerminal(runtime, {
      workspaceHandle,
      operationId,
      workspacePath,
    })
  } finally {
    options.signal?.removeEventListener('abort', cancelOnAbort)
    unsubscribe()
  }
}
