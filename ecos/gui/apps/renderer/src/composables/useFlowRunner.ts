import { ui } from '@/i18n/messages'
import { computed, ref } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkspace } from './useWorkspace'
import { CMDEnum, StateEnum, StepEnum } from '@/api/type'
import {
  runStepApi,
  rtl2gdsApi,
  startFlowOperationApi,
  startStepOperationApi,
  type RunStepResponse,
} from '@/api/flow'
import { useI18n } from '@/i18n'
import type { DesignTool } from '@ecos-studio/shared'
import {
  captureResourceStalenessContext,
  confirmStaleResourceRerun,
} from './useResourceStalenessGuard'
import {
  WORKSPACE_RESULT_INVALIDATION_SCOPES,
  type WorkspaceInvalidationScope,
} from './useWorkspaceLifecycle'
import {
  clearHomeRunArtifactResetAwaitingBackendStart,
  markHomeRunArtifactResetAwaitingBackendStart,
} from './homeRunArtifacts'
import {
  clearFlowExecutionActiveForWorkspace,
  flowExecutionActive,
  isBackendFlowProjectionUnknown,
  isFlowExecutionActiveForWorkspace,
  markFlowExecutionActiveForWorkspace,
  resetFlowExecutionState,
} from './flowExecutionState'

// ============ 模块级运行标志（run_step / rtl2gds 共用）============

/** 任意流程命令执行中为 true，供 Home flow log 等订阅，避免多实例 composable 状态不一致 */
export interface FlowRunOptions {
  step?: string
  resume?: boolean
  fromStep?: string
  toStep?: string
  rerun?: boolean
  resetDependents?: boolean
  /** Bypasses the pre-run stale-resource guard after explicit user confirmation. */
  allowStaleResources?: boolean
}

// A completed backend or frontend flow can update every Home data source. Keep
// one broad fallback for the legacy frontend RPC path when protocol events are
// delayed or unavailable; backend operations reconcile through the waiter.
const FLOW_COMPLETION_FALLBACK_SCOPES: WorkspaceInvalidationScope[] = ['all']

export {
  clearFlowExecutionActiveForWorkspace,
  flowExecutionActive,
  markFlowExecutionActiveForWorkspace,
  isFlowExecutionActiveForWorkspace,
  resetFlowExecutionState,
}

/**
 * Flow execution should not inherit transient global interaction locks.
 * These classes are used only while the user is actively resizing panes/windows;
 * if one remains on <body>, the whole UI can become unclickable.
 */
function clearTransientInteractionLocks() {
  if (typeof document === 'undefined') return
  document.body.classList.remove(
    'splitter-resizing',
    'splitter-resizing-vertical',
    'window-resizing',
  )
}

// ============ Composable ============

/**
 * 流程运行器 Hook
 * 负责处理流程的运行、停止、重置等操作
 *
 * Workspace lifecycle events 由 useWorkspace 管理。ECC-FE 与 backend 共用
 * 同一套 renderer runtime protocol，状态更新由事件消费者直接完成。
 */
export function useFlowRunner() {
  const {
    currentProject,
    ensureApiReady,
    showToast,
    invalidateWorkspaceResources,
    resourceVersions,
    waitForRuntimeOperation,
    workspaceSession,
  } = useWorkspace()
  const route = useRoute()
  const { t } = useI18n()

  function showLayoutEditGuard(reason: unknown): boolean {
    if (
      !reason ||
      typeof reason !== 'object' ||
      !('code' in reason) ||
      reason.code !== 'CHIP_VIEWER_EDIT_ACTIVE'
    )
      return false
    showToast({
      severity: 'warn',
      summary: t('chipViewerCloseFirst'),
      detail: t('chipViewerProtectEdits'),
      life: 15000,
    })
    return true
  }

  /**
   * Converts a RESOURCE_UPDATE_AVAILABLE failure into the confirmation
   * dialog. Returns true when the error was intercepted; the retry re-enters
   * the same runner with the user's allow-stale decision.
   */
  function interceptStalenessError(
    err: unknown,
    runLabel: string,
    options: FlowRunOptions,
    retryRunner: (nextOptions: FlowRunOptions) => Promise<unknown>,
    isCurrentContext: () => boolean,
  ): boolean {
    return confirmStaleResourceRerun(
      err,
      runLabel,
      async (allowStale) => {
        await retryRunner({ ...options, allowStaleResources: allowStale })
      },
      isCurrentContext,
    )
  }

  // 状态：当前 workspace 的运行态。flowExecutionActive 仍保留为全局兼容信号。
  const isRunning = computed(
    () =>
      isFlowExecutionActiveForWorkspace(currentProject.value?.path) ||
      (getCurrentDesignTool() === 'backend' &&
        isBackendFlowProjectionUnknown(currentProject.value?.path)),
  )
  const state = ref<StateEnum>(StateEnum.Invalid)
  const error = ref<string | null>(null)
  const lastRunResult = ref<RunStepResponse | null>(null)

  function currentWorkspaceRevision(): number {
    const revision = workspaceSession.value.workspaceRevision
    if (!Number.isInteger(revision)) {
      throw new Error('The current Workspace revision is unavailable.')
    }
    return revision!
  }

  /**
   * 获取当前步骤（从动态路由参数获取）
   */
  function getCurrentStep(): string | undefined {
    // 动态路由参数 :step
    const stepParam = route.params.step as string
    if (stepParam) {
      return stepParam
    }
  }

  function getCurrentWorkspacePath(): string | null {
    const path = currentProject.value?.path
    if (!path) return null
    const normalized = path.trim().replace(/\\/g, '/')
    return normalized.length > 1 && normalized.endsWith('/')
      ? normalized.slice(0, -1)
      : normalized
  }

  function getCurrentWorkspaceHandle(): string | null {
    const session = workspaceSession.value
    // A new workspace can expose its project path before the runtime session
    // has finished activation. Do not send flow commands with a stale or
    // empty handle during that transition.
    if (
      typeof session.state === 'string' &&
      (session.state !== 'active' || !session.workspaceId.trim())
    ) {
      return null
    }
    return session.workspaceId.trim() || null
  }

  function getCurrentDesignTool(): DesignTool {
    return currentProject.value?.designTool ?? 'backend'
  }

  function runtimeRequestScope(
    directory: string,
  ):
    | { designTool: 'frontend'; directory: string; workspaceHandle: string }
    | { directory: string; workspaceHandle: string }
    | null {
    const designTool = getCurrentDesignTool()
    const workspaceHandle = getCurrentWorkspaceHandle()
    if (!workspaceHandle) return null
    if (designTool === 'frontend') {
      return { designTool, directory, workspaceHandle }
    }
    return { directory, workspaceHandle }
  }

  function observeRuntimeOperation(
    operationId: string,
    directory: string,
    workspaceHandle: string,
  ): void {
    void waitForRuntimeOperation(operationId, { workspaceHandle })
      .then(() => {
        // The main-process operation tracker is authoritative when renderer IPC
        // delivery was delayed or replayed. Reconcile resource-backed panels
        // before releasing the shared run lock.
        if (getCurrentWorkspacePath() === directory) {
          invalidateWorkspaceResources(WORKSPACE_RESULT_INVALIDATION_SCOPES)
        }
      })
      .catch((reason: unknown) => {
        error.value = reason instanceof Error ? reason.message : String(reason)
        state.value = StateEnum.Imcomplete
      })
      .finally(() => {
        // The main-process tracker resolves even when the renderer missed its
        // terminal IPC event, so this lock cannot outlive the operation.
        clearFlowExecutionActiveForWorkspace(directory)
      })
  }

  /**
   * 运行当前步骤
   */
  async function runFlow(options: FlowRunOptions = {}): Promise<RunStepResponse | null> {
    const isCurrentContext = captureResourceStalenessContext()
    // 从动态路由参数获取当前步骤
    const step = options.step ?? getCurrentStep()

    if (!step) {
      console.warn('Unable to get current step')
      return null
    }

    if (!(await ensureApiReady())) {
      return { step: step as StepEnum, state: StateEnum.Invalid }
    }
    if (!isCurrentContext()) return null

    const directory = getCurrentWorkspacePath()
    const requestScope = directory ? runtimeRequestScope(directory) : null
    if (!directory || !requestScope) {
      showToast({
        severity: 'error',
        summary: ui('No Workspace Open'),
        detail: ui('Open a workspace before running a flow step.'),
        life: 5000,
      })
      return { step: step as StepEnum, state: StateEnum.Invalid }
    }

    if (isRunning.value) {
      return { step: step as StepEnum, state: StateEnum.Ongoing }
    }

    clearTransientInteractionLocks()
    markFlowExecutionActiveForWorkspace(directory)
    state.value = StateEnum.Ongoing
    error.value = null
    try {
      if (!isCurrentContext()) {
        clearFlowExecutionActiveForWorkspace(directory)
        state.value = StateEnum.Invalid
        return null
      }
      console.log('handleRunFlow', step)
      const versionsBeforeRunStep = { ...resourceVersions.value }
      const runSessionId = workspaceSession.value.sessionId

      if (getCurrentDesignTool() === 'frontend') {
        const result = await runStepApi({
          cmd: CMDEnum.run_step,
          data: {
            ...requestScope,
            step: step as StepEnum,
            rerun: Boolean(options.rerun),
            allowStaleResources: options.allowStaleResources === true,
          },
        })
        const allResourcesAlreadyInvalidated = FLOW_COMPLETION_FALLBACK_SCOPES.every(
          (key) => resourceVersions.value[key] !== versionsBeforeRunStep[key],
        )
        if (!allResourcesAlreadyInvalidated) {
          invalidateWorkspaceResources(FLOW_COMPLETION_FALLBACK_SCOPES, {
            sessionId: runSessionId,
          })
        }
        if (result.data?.state === StateEnum.Success) {
          showToast({
            severity: 'success',
            summary: ui('Step Completed'),
            detail: ui('{0} finished successfully', step),
            life: 4000,
          })
        } else {
          showToast({
            severity: 'error',
            summary: ui('Step Failed'),
            detail: ui('{0} did not complete successfully', step),
            life: 6000,
          })
        }
        return result.data
      }

      const operation = await startStepOperationApi({
        expectedWorkspaceRevision: currentWorkspaceRevision(),
        idempotencyKey: crypto.randomUUID(),
        rerun: Boolean(options.rerun),
        resetDependents: Boolean(options.resetDependents),
        step,
        workspaceHandle: requestScope.workspaceHandle,
        ...(options.allowStaleResources === true ? { allowStaleResources: true } : {}),
      })
      observeRuntimeOperation(
        operation.operationId,
        directory,
        requestScope.workspaceHandle,
      )
      lastRunResult.value = { step: step as StepEnum, state: StateEnum.Ongoing }
      showToast({
        severity: 'info',
        summary: ui('Step Started'),
        detail: ui('{0} is running', step),
        life: 3000,
      })
      return lastRunResult.value
    } catch (err) {
      if (
        interceptStalenessError(err, `${step} step`, options, runFlow, isCurrentContext)
      ) {
        clearFlowExecutionActiveForWorkspace(directory)
        state.value = StateEnum.Invalid
        return null
      }
      clearFlowExecutionActiveForWorkspace(directory)
      if (showLayoutEditGuard(err)) {
        state.value = StateEnum.Invalid
        return null
      }
      console.error('Single-step run failed:', err)
      showToast({
        severity: 'error',
        summary: ui('Step Error'),
        detail: err instanceof Error ? err.message : String(err),
        life: 6000,
      })
    } finally {
      clearTransientInteractionLocks()
      // Legacy frontend RPC calls resolve synchronously. Backend operations
      // release this lock from observeRuntimeOperation after terminal state.
      if (getCurrentDesignTool() === 'frontend') {
        clearFlowExecutionActiveForWorkspace(directory)
      }
    }
    return null
  }

  /**
   * 运行所有步骤
   *
   * 调用 rtl2gds runtime command（同步等待 ECC RPC 执行完成）。
   * 执行过程中，Electron runtime 转发 lifecycle events，
   * 前端通过 useWorkspace 中已建立的 runtime event 连接实时接收。
   */
  async function runAllFlow(options: FlowRunOptions = {}): Promise<any | null> {
    const isCurrentContext = captureResourceStalenessContext()
    if (!(await ensureApiReady())) {
      return null
    }
    if (!isCurrentContext()) return null

    const directory = getCurrentWorkspacePath()
    const designTool = getCurrentDesignTool()
    const requestScope = directory ? runtimeRequestScope(directory) : null
    if (!directory || !requestScope) {
      showToast({
        severity: 'error',
        summary: ui('No Workspace Open'),
        detail: ui('Open a workspace before running the flow.'),
        life: 5000,
      })
      return null
    }

    if (isRunning.value) {
      return null
    }

    clearTransientInteractionLocks()
    // Frontend RPC runs the complete flow synchronously and has no backend
    // rerun-prepared boundary. The awaiting marker is only meaningful for the
    // asynchronous ECC operation, where a stale Home snapshot can arrive
    // before the first authoritative step event.
    if (
      options.rerun &&
      !options.resume &&
      !options.fromStep &&
      !options.toStep &&
      designTool !== 'frontend'
    ) {
      markHomeRunArtifactResetAwaitingBackendStart(directory)
    }
    markFlowExecutionActiveForWorkspace(directory)
    state.value = StateEnum.Ongoing
    error.value = null
    try {
      if (!isCurrentContext()) {
        clearFlowExecutionActiveForWorkspace(directory)
        state.value = StateEnum.Invalid
        clearHomeRunArtifactResetAwaitingBackendStart(directory)
        return null
      }
      const flowLabel = designTool === 'frontend' ? ui('Frontend Flow') : 'RTL2GDS'
      console.log(`Starting ${flowLabel}...`)
      const runSessionId = workspaceSession.value.sessionId

      if (designTool === 'frontend') {
        const result = await rtl2gdsApi({
          cmd: CMDEnum.rtl2gds,
          data: {
            ...requestScope,
            rerun: Boolean(options.rerun),
            allowStaleResources: options.allowStaleResources === true,
          },
        })
        console.log('rtl2gds result:', result)
        invalidateWorkspaceResources(FLOW_COMPLETION_FALLBACK_SCOPES, {
          sessionId: runSessionId,
        })
        if (result.response === 'success') {
          state.value = StateEnum.Success
          showToast({
            severity: 'success',
            summary: `${flowLabel} Completed`,
            detail: ui('All flow steps finished successfully'),
            life: 5000,
          })
        } else {
          state.value = StateEnum.Imcomplete
          error.value = result.message?.[0] || `${flowLabel} failed`
          showToast({
            severity: 'error',
            summary: ui('{0} Failed', flowLabel),
            detail: error.value ?? 'Unknown error',
            life: 8000,
          })
        }
        return result.data
      }

      const operation = await startFlowOperationApi({
        ...(options.resume !== undefined ? { resume: options.resume } : {}),
        ...(options.fromStep !== undefined ? { fromStep: options.fromStep } : {}),
        ...(options.toStep !== undefined ? { toStep: options.toStep } : {}),
        expectedWorkspaceRevision: currentWorkspaceRevision(),
        idempotencyKey: crypto.randomUUID(),
        rerun: Boolean(options.rerun),
        workspaceHandle: requestScope.workspaceHandle,
        ...(options.allowStaleResources === true ? { allowStaleResources: true } : {}),
      })
      // Keep the rerun marker until the backend emits its authoritative
      // rerun-prepared protocol event. A failed start must clear it below.
      observeRuntimeOperation(
        operation.operationId,
        directory,
        requestScope.workspaceHandle,
      )
      showToast({
        severity: 'info',
        summary: options.resume
          ? 'Flow Resumed'
          : options.fromStep || options.toStep
            ? 'Flow Range Started'
            : 'RTL2GDS Started',
        detail: ui('Flow is running in ECC.'),
        life: 3000,
      })
      return operation
    } catch (err) {
      if (
        interceptStalenessError(err, 'full flow', options, runAllFlow, isCurrentContext)
      ) {
        clearFlowExecutionActiveForWorkspace(directory)
        clearHomeRunArtifactResetAwaitingBackendStart(directory)
        state.value = StateEnum.Invalid
        return null
      }
      clearFlowExecutionActiveForWorkspace(directory)
      clearHomeRunArtifactResetAwaitingBackendStart(directory)
      if (showLayoutEditGuard(err)) {
        state.value = StateEnum.Invalid
        return null
      }
      console.error('Run-all flow failed:', err)
      error.value = err instanceof Error ? err.message : String(err)
      state.value = StateEnum.Imcomplete
      showToast({
        severity: 'error',
        summary: `${designTool === 'frontend' ? ui('Frontend Flow') : 'RTL2GDS'} Error`,
        detail: error.value ?? 'Unknown error',
        life: 8000,
      })
    } finally {
      clearTransientInteractionLocks()
      // Frontend RPC completes synchronously and has no backend rerun-prepared
      // event to consume the marker. Backend operations consume it from the
      // runtime protocol (or the catch path when startFlow fails).
      if (designTool === 'frontend') {
        clearHomeRunArtifactResetAwaitingBackendStart(directory)
        clearFlowExecutionActiveForWorkspace(directory)
      }
    }
    return null
  }

  return {
    // 状态
    isRunning,
    state,
    error,
    lastRunResult,

    // 方法
    runFlow,
    runAllFlow,
  }
}
