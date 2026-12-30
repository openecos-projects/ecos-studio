import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import {
  normalizeLocalPath,
  type DesignRuntimeEvent,
  type EccBackgroundOperation,
  type EccRuntimeStepSnapshot,
} from '@ecos-studio/shared'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import {
  backendRuntimeEventKind,
  backendRuntimeEventPayload,
  backendRuntimeEventState,
  backendRuntimeEventStep,
  backendRuntimeEventTerminalState,
} from '@/api/backendRuntimeEvents'
import {
  readOptionalProjectTextFileChunk,
  readOptionalProjectTextFileTail,
} from '@/utils/projectFiles'
import { resolveProjectPathAccess } from '@/utils/projectFs'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import { isFlowExecutionActiveForWorkspace } from './useFlowRunner'
import { useWorkspace } from './useWorkspace'
import { watchRuntimeEvents } from './watchRuntimeEvents'
import { isObsoleteBackendFlowStep } from './backendFlowProjection'

export interface FlowLogSegment {
  stepName: string
  tool: string
  state: string
  runtime?: string
  peakMemoryMb?: number | null
  failed: boolean
  missing: boolean
  live?: boolean
  startedAtMs?: number
  truncated?: boolean
  totalSize?: number
  lastReadOffsetBytes?: number
  logPath?: string
  contentComplete?: boolean
  contentLoading?: boolean
}

export interface FlowLogViewProps {
  workspacePath?: string
  activeStepName: string
  contentByKey: Record<string, string>
  ensureContent: (segment: FlowLogSegment) => Promise<boolean>
  error: string | null
  executionActive: boolean
  loading: boolean
  segments: FlowLogSegment[]
}

const flowLogSegmentsState = ref<FlowLogSegment[]>([])
const flowLogContentState = shallowRef<Record<string, string>>({})
const flowLogStepNameState = ref('')
const flowLogErrorState = ref<string | null>(null)
const flowLogRerunAffectedStepsState = ref<string[]>([])
const flowLogLoadingState = ref(false)
const flowLogCursorByKey = new Map<string, number>()
const fullContentLoads = new Map<string, Promise<boolean>>()
const MAX_RUNTIME_LOG_CHARS = 128 * 1024
const MAX_FILE_LOG_CHARS = 512 * 1024
const LIVE_LOG_CHUNK_BYTES = 64 * 1024
let activeWorkspacePath = ''
let activeWorkspaceSessionId = ''
let loadGeneration = 0

function segmentKey(segment: Pick<FlowLogSegment, 'stepName' | 'tool'>): string {
  return `${segment.stepName}\u001f${segment.tool}`
}

function normalizedPath(path: unknown): string {
  if (typeof path !== 'string') return ''
  return path.trim().replace(/\\/g, '/').replace(/\/$/, '').toLowerCase()
}

function formatLogSize(sizeBytes: number): string {
  if (!Number.isFinite(sizeBytes) || sizeBytes < 0) return '0 B'
  if (sizeBytes < 1024) return `${sizeBytes} B`
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
}

interface LogTail {
  content: string
  truncated: boolean
  sizeBytes: number
}

function presentableLogTail(tail: LogTail): string {
  if (!tail.truncated) return tail.content
  // The tail window can start mid-line; drop the partial first line.
  const firstNewline = tail.content.indexOf('\n')
  const body = firstNewline >= 0 ? tail.content.slice(firstNewline + 1) : tail.content
  const banner = `… Log truncated — showing the last ${formatLogSize(body.length)} of a ${formatLogSize(tail.sizeBytes)} file. Open the log on disk for the full output. …`
  return `${banner}\n\n${body}`
}

function setContent(key: string, content: string): void {
  flowLogContentState.value = { ...flowLogContentState.value, [key]: content }
}

function appendContent(key: string, chunk: string): void {
  if (!chunk) return
  const content = `${flowLogContentState.value[key] ?? ''}${chunk}`
  setContent(
    key,
    content.length > MAX_RUNTIME_LOG_CHARS
      ? content.slice(content.length - MAX_RUNTIME_LOG_CHARS)
      : content,
  )
}

function deleteContent(key: string): void {
  if (!(key in flowLogContentState.value)) return
  const next = { ...flowLogContentState.value }
  delete next[key]
  flowLogContentState.value = next
}

function resetFlowLogState(): void {
  loadGeneration += 1
  flowLogSegmentsState.value = []
  flowLogContentState.value = {}
  flowLogStepNameState.value = ''
  flowLogErrorState.value = null
  flowLogRerunAffectedStepsState.value = []
  flowLogLoadingState.value = false
  flowLogCursorByKey.clear()
  fullContentLoads.clear()
}

export function resetSharedFlowLogWorkspaceState(): void {
  activeWorkspacePath = ''
  activeWorkspaceSessionId = ''
  resetFlowLogState()
}

export function prepareFlowLogSegmentsForRerun(stepNames: readonly string[]): void {
  const affected = new Set(
    stepNames.map((step) => step.trim().toLowerCase()).filter(Boolean),
  )
  if (affected.size === 0) return
  flowLogSegmentsState.value = flowLogSegmentsState.value.filter((segment) => {
    if (!affected.has(segment.stepName.trim().toLowerCase())) return true
    const key = segmentKey(segment)
    deleteContent(key)
    flowLogCursorByKey.delete(key)
    fullContentLoads.delete(key)
    return false
  })
  if (affected.has(flowLogStepNameState.value.trim().toLowerCase())) {
    flowLogStepNameState.value = ''
  }
}

function sameSegment(segment: FlowLogSegment, stepName: string, tool: string): boolean {
  return (
    segment.stepName.trim().toLowerCase() === stepName.trim().toLowerCase() &&
    (!tool ||
      !segment.tool ||
      segment.tool.trim().toLowerCase() === tool.trim().toLowerCase())
  )
}

function restartLogSegment(
  previous: FlowLogSegment,
  next: FlowLogSegment,
  startedAtMs?: number | null,
): void {
  const key = segmentKey(previous)
  deleteContent(key)
  flowLogCursorByKey.delete(key)
  fullContentLoads.delete(key)
  next.contentComplete = false
  next.contentLoading = false
  next.lastReadOffsetBytes = 0
  next.truncated = false
  next.startedAtMs = startedAtMs ?? Date.now()
}

function upsertRuntimeSegment(input: {
  stepName: string
  tool: string
  state: string
  live: boolean
  failed?: boolean
  peakMemoryMb?: number | null
  runtime?: string
  startedAtMs?: number | null
}): FlowLogSegment {
  const index = flowLogSegmentsState.value.findIndex((segment) =>
    sameSegment(segment, input.stepName, input.tool),
  )
  const previous = index >= 0 ? flowLogSegmentsState.value[index] : undefined
  const next: FlowLogSegment = {
    ...(previous ?? {
      failed: false,
      missing: false,
      stepName: input.stepName,
      tool: input.tool,
    }),
    failed: input.failed ?? false,
    live: input.live,
    missing: false,
    peakMemoryMb: input.peakMemoryMb ?? previous?.peakMemoryMb,
    runtime: input.runtime ?? previous?.runtime,
    state: input.state,
    stepName: input.stepName,
    tool: input.tool || previous?.tool || '',
  }
  if (input.startedAtMs === null) {
    delete next.startedAtMs
  } else if (typeof input.startedAtMs === 'number') {
    next.startedAtMs = input.startedAtMs
    delete next.runtime
  } else if (input.live && typeof next.startedAtMs !== 'number') {
    next.startedAtMs = Date.now()
  }
  if (previous && !previous.live && input.live)
    restartLogSegment(previous, next, input.startedAtMs)
  if (index < 0) flowLogSegmentsState.value.push(next)
  else flowLogSegmentsState.value[index] = next
  return next
}

function currentStepName(segments: readonly FlowLogSegment[]): string {
  return (
    segments.find((segment) => segment.live)?.stepName ??
    [...segments].reverse().find((segment) => !segment.missing)?.stepName ??
    ''
  )
}

function isFailedState(state: string): boolean {
  return ['incomplete', 'invalid', 'failed', 'error'].includes(state.trim().toLowerCase())
}

function rerunPreparedForWorkspace(
  event: DesignRuntimeEvent,
  workspacePath: string,
): string[] | null {
  if (backendRuntimeEventKind(event) !== 'operation.rerun_prepared') return null
  const payload = backendRuntimeEventPayload(event)
  const eventWorkspace = normalizedPath(event.workspaceDirectory)
  if (eventWorkspace && eventWorkspace !== normalizedPath(workspacePath)) return null
  return Array.isArray(payload.affectedSteps)
    ? payload.affectedSteps.filter((step): step is string => typeof step === 'string')
    : []
}

function eventMatchesWorkspace(
  event: DesignRuntimeEvent,
  workspaceHandle: string,
  workspacePath: string,
): boolean {
  if ('workspaceHandle' in event && event.workspaceHandle) {
    return event.workspaceHandle === workspaceHandle
  }
  const eventWorkspace = normalizedPath(event.workspaceDirectory)
  return Boolean(eventWorkspace && eventWorkspace === normalizedPath(workspacePath))
}

export function useBackendFlowLogs() {
  const {
    backendRuntimeEvents,
    backendRuntimeEventVersion,
    currentProject,
    workspaceSession,
  } = useWorkspace()
  const backgroundOperations = useBackgroundOperationStore()
  const handledEventIds = new Set<string>()
  const handledEventObjects = new WeakSet<object>()

  function matchesWorkspace(operation: EccBackgroundOperation): boolean {
    return Boolean(
      (operation.workspaceHandle &&
        operation.workspaceHandle === workspaceSession.value.workspaceId) ||
      (currentProject.value?.path &&
        normalizeLocalPath(operation.workspaceDirectory) ===
          normalizeLocalPath(currentProject.value.path)),
    )
  }

  const activeOperation = computed(() =>
    backgroundOperations.operations.find(
      (operation) =>
        matchesWorkspace(operation) && ['running', 'queued'].includes(operation.state),
    ),
  )
  const currentWorkspaceFlowExecutionActive = computed(
    () =>
      isFlowExecutionActiveForWorkspace(currentProject.value?.path) ||
      Boolean(activeOperation.value),
  )

  function shouldProcess(event: DesignRuntimeEvent): boolean {
    const eventId = event.type === 'runtime.protocol' ? event.event.eventId : undefined
    if (typeof eventId === 'string' && eventId) {
      if (handledEventIds.has(eventId)) return false
      handledEventIds.add(eventId)
      if (handledEventIds.size > 512) {
        handledEventIds.delete(handledEventIds.values().next().value!)
      }
      return true
    }
    if (handledEventObjects.has(event)) return false
    handledEventObjects.add(event)
    return true
  }

  function processRuntimeEvent(event: DesignRuntimeEvent): void {
    const workspacePath = currentProject.value?.path
    if (
      !workspacePath ||
      !eventMatchesWorkspace(event, workspaceSession.value.workspaceId, workspacePath) ||
      !shouldProcess(event)
    )
      return
    const affected = rerunPreparedForWorkspace(event, workspacePath)
    if (affected) {
      flowLogRerunAffectedStepsState.value = affected
      prepareFlowLogSegmentsForRerun(affected)
      return
    }
    const record = backendRuntimeEventPayload(event)
    const protocolType = backendRuntimeEventKind(event)
    const terminalState = backendRuntimeEventTerminalState(event)
    if (
      terminalState &&
      terminalState !== 'succeeded' &&
      protocolType !== 'step.completed'
    ) {
      flowLogSegmentsState.value = flowLogSegmentsState.value.map((segment) => {
        if (!segment.live) return segment
        const next = { ...segment, live: false }
        delete next.startedAtMs
        return next
      })
      void refreshFlowLogs()
      return
    }
    const stepName = backendRuntimeEventStep(event) ?? ''
    const tool = typeof record.tool === 'string' ? record.tool : ''
    if (!stepName || isObsoleteBackendFlowStep(stepName)) return

    if (protocolType === 'step.started') {
      const segment = upsertRuntimeSegment({
        live: true,
        startedAtMs: Date.now(),
        state: backendRuntimeEventState(event) ?? 'Ongoing',
        stepName,
        tool,
      })
      const key = segmentKey(segment)
      deleteContent(key)
      flowLogCursorByKey.delete(key)
      fullContentLoads.delete(key)
      flowLogStepNameState.value = stepName
      flowLogErrorState.value = null
      return
    }

    if (protocolType === 'step.log' && typeof record.chunk === 'string') {
      const segment = upsertRuntimeSegment({
        live: true,
        state: backendRuntimeEventState(event) ?? 'Ongoing',
        stepName,
        tool,
      })
      const key = segmentKey(segment)
      const cursor =
        typeof record.cursor === 'number' && Number.isFinite(record.cursor)
          ? record.cursor
          : null
      if (cursor === null || cursor > (flowLogCursorByKey.get(key) ?? -1)) {
        appendContent(key, record.chunk)
        if (cursor !== null) flowLogCursorByKey.set(key, cursor)
      }
      flowLogStepNameState.value = stepName
      flowLogErrorState.value = null
      return
    }

    if (protocolType === 'step.completed') {
      const state = backendRuntimeEventState(event) ?? 'Success'
      const segment = upsertRuntimeSegment({
        failed: isFailedState(state),
        live: false,
        startedAtMs: null,
        state,
        stepName,
        tool,
      })
      const finalLog = typeof record.finalLog === 'string' ? record.finalLog : ''
      const key = segmentKey(segment)
      if (finalLog) setContent(key, finalLog)
      flowLogCursorByKey.delete(key)
      const index = flowLogSegmentsState.value.indexOf(segment)
      if (index >= 0) {
        flowLogSegmentsState.value[index] = {
          ...segment,
          contentComplete: false,
          contentLoading: false,
          totalSize: new TextEncoder().encode(finalLog).byteLength,
          truncated: finalLog.length >= 64 * 1024,
        }
      }
      flowLogStepNameState.value = stepName
      flowLogErrorState.value = null
      // ECC persists the final step.runtime to flow.json before emitting
      // step.completed, so refresh to replace the live ticker's estimate.
      void refreshFlowLogs()
    }
  }

  function consumeRuntimeEvents(events: readonly DesignRuntimeEvent[]): void {
    for (const event of events) processRuntimeEvent(event)
  }

  function consumeOperationFlow(steps: readonly EccRuntimeStepSnapshot[]): void {
    const resetSteps = new Set(
      steps
        .filter((step) => step.state.trim().toLowerCase() === 'unstart')
        .map((step) => step.name.trim().toLowerCase()),
    )
    if (resetSteps.size > 0) {
      flowLogSegmentsState.value = flowLogSegmentsState.value.filter((segment) => {
        if (!resetSteps.has(segment.stepName.trim().toLowerCase())) return true
        const key = segmentKey(segment)
        deleteContent(key)
        flowLogCursorByKey.delete(key)
        fullContentLoads.delete(key)
        return false
      })
    }
    for (const step of steps) {
      if (step.state.trim().toLowerCase() === 'unstart') continue
      const live = step.state.trim().toLowerCase() === 'ongoing'
      upsertRuntimeSegment({
        failed: isFailedState(step.state),
        live,
        peakMemoryMb: step.peakMemory,
        runtime: step.runtime,
        startedAtMs: live ? undefined : null,
        state: step.state,
        stepName: step.name,
        tool: step.tool,
      })
    }
    flowLogStepNameState.value = currentStepName(flowLogSegmentsState.value)
    flowLogErrorState.value = null
    void refreshFlowLogs()
  }

  async function refreshFlowLogs(): Promise<void> {
    const generation = ++loadGeneration
    const startingEmpty = flowLogSegmentsState.value.length === 0
    if (!currentProject.value?.path) {
      if (startingEmpty) flowLogSegmentsState.value = []
      return
    }
    if (startingEmpty) flowLogLoadingState.value = true
    flowLogErrorState.value = null
    try {
      const index = await getWorkspaceResourceIndexApi()
      if (generation !== loadGeneration) return
      const existing = new Map(
        flowLogSegmentsState.value.map((segment) => [segmentKey(segment), segment]),
      )
      // The resource index provides log paths and may still describe the previous run.
      const operationSteps = new Map(
        activeOperation.value?.flow?.steps.map((step) => [
          segmentKey({ stepName: step.name, tool: step.tool }),
          step,
        ]),
      )
      const next = index.flow.steps.flatMap((step) => {
        if (isObsoleteBackendFlowStep(step.name)) return []
        const operationStep = operationSteps.get(
          segmentKey({ stepName: step.name, tool: step.tool }),
        )
        const state = operationStep?.state ?? step.state
        if (state.trim().toLowerCase() === 'unstart') return []
        const logPath = step.resources.log.file?.path
        const base: FlowLogSegment = {
          live: state.trim().toLowerCase() === 'ongoing',
          failed: isFailedState(state),
          missing: !logPath,
          peakMemoryMb:
            operationStep?.peakMemory ??
            step.peakMemoryMb ??
            (typeof step.info['peak memory (mb)'] === 'number'
              ? step.info['peak memory (mb)']
              : null),
          runtime: operationStep?.runtime ?? step.runtime,
          state,
          stepName: step.name,
          tool: step.tool,
          ...(logPath ? { logPath } : {}),
        }
        const prior = existing.get(segmentKey(base))
        if (!prior) return [base]
        const merged = {
          ...prior,
          ...base,
          logPath,
        }
        if (!prior.live && merged.live) restartLogSegment(prior, merged)
        if (!merged.live) delete merged.startedAtMs
        return [merged]
      })
      const nextKeys = new Set(next.map(segmentKey))
      for (const segment of existing.values()) {
        if (!nextKeys.has(segmentKey(segment))) next.push(segment)
      }
      const alive = new Set(next.map(segmentKey))
      for (const key of Object.keys(flowLogContentState.value)) {
        if (!alive.has(key)) deleteContent(key)
      }
      flowLogSegmentsState.value = next
      flowLogStepNameState.value = currentStepName(next)
    } catch (error) {
      if (generation !== loadGeneration) return
      flowLogErrorState.value = error instanceof Error ? error.message : String(error)
    } finally {
      if (generation === loadGeneration) flowLogLoadingState.value = false
    }
  }

  async function ensureFlowLogSegmentContentLoaded(
    requested: FlowLogSegment,
  ): Promise<boolean> {
    let segment = flowLogSegmentsState.value.find((candidate) =>
      sameSegment(candidate, requested.stepName, requested.tool),
    )
    if (!segment?.logPath) {
      await refreshFlowLogs()
      segment = flowLogSegmentsState.value.find((candidate) =>
        sameSegment(candidate, requested.stepName, requested.tool),
      )
    }
    if (!segment?.logPath) return false
    const key = segmentKey(segment)
    if (segment.live) return await loadLiveSegmentContent(segment, key)
    if (segment.contentComplete && key in flowLogContentState.value) return true
    const inFlight = fullContentLoads.get(key)
    if (inFlight) return await inFlight

    const isCurrentLoad = (): boolean => fullContentLoads.get(key) === load
    const load: Promise<boolean> = (async () => {
      const logPath = await resolveProjectPathAccess(segment!.logPath!)
      if (!logPath || !isCurrentLoad()) return false
      const mark = (partial: Partial<FlowLogSegment>): void => {
        const index = flowLogSegmentsState.value.findIndex((candidate) =>
          sameSegment(candidate, requested.stepName, requested.tool),
        )
        if (index >= 0) {
          flowLogSegmentsState.value[index] = {
            ...flowLogSegmentsState.value[index]!,
            ...partial,
          }
        }
      }
      mark({ contentLoading: true })
      try {
        const tail = await readOptionalProjectTextFileTail(logPath, MAX_FILE_LOG_CHARS)
        if (!isCurrentLoad()) return false
        if (!tail) {
          mark({ contentLoading: false, missing: true })
          return false
        }
        setContent(key, presentableLogTail(tail))
        mark({
          contentComplete: true,
          contentLoading: false,
          lastReadOffsetBytes: tail.sizeBytes,
          missing: false,
          totalSize: tail.sizeBytes,
          truncated: tail.truncated,
        })
        return true
      } catch (error) {
        if (!isCurrentLoad()) return false
        flowLogErrorState.value = error instanceof Error ? error.message : String(error)
        mark({ contentLoading: false })
        return false
      }
    })().finally(() => {
      if (fullContentLoads.get(key) === load) fullContentLoads.delete(key)
    })
    fullContentLoads.set(key, load)
    return await load
  }

  async function loadLiveSegmentContent(
    requested: FlowLogSegment,
    key: string,
  ): Promise<boolean> {
    const inFlight = fullContentLoads.get(key)
    if (inFlight) return await inFlight
    const isCurrentLoad = (): boolean => fullContentLoads.get(key) === load
    const load: Promise<boolean> = (async () => {
      const logPath = await resolveProjectPathAccess(requested.logPath!)
      if (!logPath || !isCurrentLoad()) return false
      const mark = (partial: Partial<FlowLogSegment>): void => {
        const index = flowLogSegmentsState.value.findIndex((candidate) =>
          sameSegment(candidate, requested.stepName, requested.tool),
        )
        if (index >= 0) {
          flowLogSegmentsState.value[index] = {
            ...flowLogSegmentsState.value[index]!,
            ...partial,
          }
        }
      }
      try {
        let offset = requested.lastReadOffsetBytes ?? 0
        let chunk = await readOptionalProjectTextFileChunk(
          logPath,
          offset,
          LIVE_LOG_CHUNK_BYTES,
        )
        if (!isCurrentLoad()) return false
        if (!chunk) {
          mark({ missing: true })
          return false
        }
        if (chunk.sizeBytes < offset) {
          offset = 0
          setContent(key, '')
          chunk = await readOptionalProjectTextFileChunk(
            logPath,
            offset,
            LIVE_LOG_CHUNK_BYTES,
          )
          if (!isCurrentLoad()) return false
          if (!chunk) {
            mark({ missing: true })
            return false
          }
        }
        appendContent(key, chunk.content)
        mark({
          contentComplete: false,
          lastReadOffsetBytes: chunk.nextOffsetBytes,
          missing: false,
          totalSize: chunk.sizeBytes,
          truncated: false,
        })
        flowLogErrorState.value = null
        return true
      } catch (error) {
        if (!isCurrentLoad()) return false
        flowLogErrorState.value = error instanceof Error ? error.message : String(error)
        return false
      }
    })().finally(() => {
      if (fullContentLoads.get(key) === load) fullContentLoads.delete(key)
    })
    fullContentLoads.set(key, load)
    return await load
  }

  watch(
    () => [currentProject.value?.path, workspaceSession.value.sessionId] as const,
    ([path, sessionId]) => {
      const normalized = normalizedPath(path)
      if (normalized !== activeWorkspacePath || sessionId !== activeWorkspaceSessionId) {
        activeWorkspacePath = normalized
        activeWorkspaceSessionId = sessionId
        resetFlowLogState()
      }
      if (path) void refreshFlowLogs()
    },
    { immediate: true },
  )
  watchRuntimeEvents(
    backendRuntimeEvents,
    backendRuntimeEventVersion,
    consumeRuntimeEvents,
    { replay: true },
  )
  watch(
    () => activeOperation.value?.flow?.steps,
    (steps, previousSteps) => {
      if (steps) consumeOperationFlow(steps)
      else if (previousSteps && currentProject.value?.path) void refreshFlowLogs()
    },
    { deep: true, immediate: true },
  )

  onUnmounted(() => {
    handledEventIds.clear()
  })

  return {
    currentWorkspaceFlowExecutionActive,
    ensureFlowLogSegmentContentLoaded,
    ensureFlowLogsLoaded: refreshFlowLogs,
    expandFlowLogSegment: ensureFlowLogSegmentContentLoaded,
    flowLogContentByKey: flowLogContentState,
    flowLogError: flowLogErrorState,
    flowLogLoading: flowLogLoadingState,
    flowLogRerunAffectedSteps: flowLogRerunAffectedStepsState,
    flowLogSegments: flowLogSegmentsState,
    flowLogStepName: flowLogStepNameState,
    refreshFlowLogs,
  }
}
