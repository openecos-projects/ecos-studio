import { ui } from '@/i18n/messages'
import {
  frontendWorkspaceOptions,
  frontendInputsRequireBackup,
} from '@/utils/frontendWorkspaceConfig'
import { ref, getCurrentInstance } from 'vue'
import { getActivePinia } from 'pinia'
import type {
  DesignRuntimeEvent,
  DesignTool,
  DesktopSettingsValue,
  ProjectManifest,
  WorkspaceDirectoryReplacement,
} from '@ecos-studio/shared'
import type { Project, ProjectStatus, WorkspaceConfig } from '../types'
import { useRouter } from 'vue-router'
import { useToast } from 'primevue/usetoast'
import { getDesktopApi } from '@/platform/desktop'
import {
  closeWorkspaceApi,
  backendWorkspaceOptions,
  loadWorkspaceApi,
  createWorkspaceApi,
  updateWorkspaceApi,
} from '../api'
import { loadWorkspaceParameterDisplayIndex } from '../api/workspaceParameterCatalog'
import * as runtimeEventApi from '../api/runtimeEvents'
import type {
  FrontendRuntimeEventClient,
  FrontendRuntimeEventResponse,
} from '../api/runtimeEvents'
import {
  backendRuntimeEventMessage,
  backendRuntimeEventOperationId,
  backendRuntimeEventTerminalState,
  connectBackendRuntimeEventSession,
  type BackendRuntimeEventClient,
  type BackendRuntimeEventClientOptions,
} from '../api/backendRuntimeEvents'
import {
  clearFlowExecutionActiveForWorkspace,
  isFlowExecutionActiveForWorkspace,
} from './flowExecutionState'
import { clearBackendOptimisticRun } from './backendFlowOptimisticRun'
import { finishRuntimeStepRender } from './runtimeStepRenderSync'
import { setDesktopWindowTitle } from './windowTitle'
import { useNotificationStore } from '@/stores/notificationStore'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'
import {
  useWorkspaceLifecycle,
  WORKSPACE_RESULT_INVALIDATION_SCOPES,
  type WorkspaceSession,
  type WorkspaceInvalidationScope,
} from './useWorkspaceLifecycle'
import {
  readWorkspaceFlowResourceApi,
  readWorkspaceParametersResourceApi,
} from '@/api/workspaceResources'
import {
  notifyWorkspaceRerunPrepared,
  requestHomeRunArtifactReset,
} from './homeRunArtifacts'
import {
  recordWorkspaceReplacementBackup,
  rewriteWorkspaceConfigPathsForReplacement,
  workspaceParentPath,
} from './workspaceReplacement'
import {
  resolveProjectRouteContextForWorkspace,
  type ProjectRouteContext,
} from '@/utils/projectManifestRegistration'
import {
  rememberProjectHistoryEntry,
  rememberProjectHistoryFromManifest,
} from '@/utils/projectHistory'
import {
  discoverProjectForWorkspace,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { recentProjectFreshness, recentProjectSnapshot } from './recentProjectSnapshot'
import { classifyWorkspaceOpenError } from '@ecos-studio/shared'
import { useSnapshotOpenRecovery } from './useSnapshotOpenRecovery'

import {
  addToRecent,
  normalizePath,
  recentProjects,
  registerCreatedWorkspace,
  serializeProject,
  workspaceNameFromPath,
  type SerializedProject,
} from './recentProjects'

const currentProject = ref<Project | null>()
let openProjectRequestSequence = 0
let activeCurrentProjectPathOwner: number | null = null
let activeProjectRootOwner: number | null = null
let currentProjectPathMutationQueue = Promise.resolve()
let projectRootMutationQueue = Promise.resolve()
let activeWorkspaceCreationRequest = false

interface PendingWorkspaceOpen {
  path: string
  designTool: DesignTool
  handle: string
}

// App and the workspace view can restore through separate composable instances.
const pendingWorkspaceOpens = new Set<PendingWorkspaceOpen>()
const pendingWorkspaceHandles = new Map<
  string,
  { path: string; designTool: DesignTool; committed: boolean; owned: boolean }
>()

async function loadPendingWorkspace(pending: PendingWorkspaceOpen) {
  pendingWorkspaceOpens.add(pending)
  const { path, designTool } = pending
  const response =
    designTool === 'frontend'
      ? await loadWorkspaceApi(path, designTool)
      : await loadWorkspaceApi(path)
  if (response.response === 'success') {
    pending.handle = workspaceRuntimeIdFromResponseData(response.data, designTool, path)
    const owner = pendingWorkspaceHandles.get(pending.handle) ?? {
      path: normalizePath(path),
      designTool,
      committed: false,
      owned: false,
    }
    owner.owned ||= !response.data.reused
    pendingWorkspaceHandles.set(pending.handle, owner)
  }
  return response
}

function enqueueCurrentProjectPathMutation<T>(operation: () => Promise<T>): Promise<T> {
  const next = currentProjectPathMutationQueue.then(operation, operation)
  currentProjectPathMutationQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function enqueueProjectRootMutation<T>(operation: () => Promise<T>): Promise<T> {
  const next = projectRootMutationQueue.then(operation, operation)
  projectRootMutationQueue = next.then(
    () => undefined,
    () => undefined,
  )
  return next
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function workspaceHandleFromResponseData(
  data: { directory?: string; workspace_handle?: string; workspaceHandle?: string },
  fallback?: string,
): string {
  return data.workspaceHandle || data.workspace_handle || data.directory || fallback || ''
}

function workspaceRuntimeIdFromResponseData(
  data: { directory?: string; workspace_handle?: string; workspaceHandle?: string },
  _designTool: DesignTool,
  fallback?: string,
): string {
  return workspaceHandleFromResponseData(data, fallback)
}

function scheduleStepRefresh(options: {
  eventId: string
  operationId: string
  workspaceHandle: string
  step: string
  stepCommitId?: string
  workspaceRevision?: number
}): void {
  void finishRuntimeStepRender({
    eventId: options.eventId,
    operationId: options.operationId,
    workspaceHandle: options.workspaceHandle,
    step: options.step,
    stepCommitId: options.stepCommitId ?? options.eventId,
    workspaceRevision: options.workspaceRevision,
  }).catch((error) => {
    console.warn('Failed to refresh data after an ECC step commit:', error)
  })
}

// Runtime event connection（workspace 级别，跟随 workspace 生命周期）
const runtimeEventClient = ref<FrontendRuntimeEventClient | null>(null)
const runtimeEvents = ref<FrontendRuntimeEventResponse[]>([])
const runtimeEventVersion = ref(0)
const backendRuntimeEventClient = ref<BackendRuntimeEventClient | null>(null)
const backendRuntimeEvents = ref<DesignRuntimeEvent[]>([])
const backendRuntimeEventVersion = ref(0)
const backendNonLogEventVersion = ref(0)
const notificationStore = useNotificationStore()
const handledRefreshRuntimeEvents = new Set<string>()
const handledRuntimeProtocolEvents = new Set<string>()
let unregisterRuntimeEventCleanup: (() => void) | null = null

const workspaceLifecycle = useWorkspaceLifecycle()

/** 准备工作区就绪时由 App 层显示全屏加载遮罩 */
const runtimeBackendConnecting = ref(false)
const runtimeBackendTitle = ref('Preparing your workspace')
const runtimeBackendSubtitle = ref(
  'First load or restoring your project may take a moment',
)
const lastWorkspaceCreationError = ref('')
const lastWorkspaceCreationId = ref('')

// Toast 实例（在首次组件上下文调用时初始化）
let _toast: ReturnType<typeof useToast> | null = null

// 应用名称常量
const APP_NAME = 'ECOS Studio'

async function getSetting<T>(key: string): Promise<T | null> {
  const desktopApi = getDesktopApi()
  return (await desktopApi.settings.get(key)) as T | null
}

async function setSetting(key: string, value: unknown): Promise<void> {
  const desktopApi = getDesktopApi()
  await desktopApi.settings.set(key, value as DesktopSettingsValue)
}

async function deleteSetting(key: string): Promise<void> {
  const desktopApi = getDesktopApi()
  await desktopApi.settings.delete(key)
}

async function pickDirectory(title: string): Promise<string | null> {
  const desktopApi = getDesktopApi()
  return await desktopApi.dialog.pickDirectory({ title })
}

/**
 * 更新窗口标题
 * @param projectName 项目名称，为空时显示默认标题
 */
async function updateWindowTitle(projectName?: string) {
  try {
    const title = projectName ? `${projectName}` : APP_NAME
    await setDesktopWindowTitle(title)
  } catch (error) {
    console.error('Failed to update window title:', error)
  }
}

export function useWorkspace() {
  const router = useRouter()
  // 在组件 setup 上下文中初始化 Toast（仅初始化一次）
  if (!_toast && getCurrentInstance()) {
    _toast = useToast()
  }

  /**
   * 显示 Toast 通知（全局可用，挂载在 workspace 单例上）
   */
  function showToast(options: {
    severity?: 'success' | 'info' | 'warn' | 'error' | 'secondary' | 'contrast'
    summary: string
    detail?: string
    life?: number
  }) {
    if (options.severity === 'error' || options.severity === 'warn') {
      notificationStore.addNotification({
        severity: options.severity,
        title: options.summary,
        message: options.detail || options.summary,
      })
    }
    if (_toast) {
      _toast.add({
        severity: options.severity ?? 'info',
        summary: options.summary,
        detail: options.detail,
        life: options.life ?? 4000,
      })
    } else {
      console.warn(
        '[useWorkspace] Toast not initialized — called outside component context?',
      )
    }
  }

  const releaseWorkspaceHandle = async (
    workspaceHandle: string,
    designTool: DesignTool = 'backend',
  ): Promise<void> => {
    if (!workspaceHandle) return
    try {
      await closeWorkspaceApi(workspaceHandle, designTool)
    } catch (error) {
      console.warn('Failed to close design workspace session:', error)
    }
  }

  const finishWorkspaceOpen = async (
    pending: PendingWorkspaceOpen,
    committed: boolean,
  ) => {
    pendingWorkspaceOpens.delete(pending)
    const current = pendingWorkspaceHandles.get(pending.handle)
    if (current && committed) current.committed = true
    const remaining = [...pendingWorkspaceOpens]
    const releases: Promise<void>[] = []
    for (const [handle, owner] of pendingWorkspaceHandles) {
      // Coalesced replies may arrive in different IPC turns. Until a reply arrives,
      // a same-directory open is also a potential owner of this handle.
      const inUse = remaining.some((other) =>
        other.handle
          ? other.handle === handle
          : other.designTool === owner.designTool &&
            normalizePath(other.path) === owner.path,
      )
      if (inUse) continue
      pendingWorkspaceHandles.delete(handle)
      if (
        owner.owned &&
        !owner.committed &&
        handle !== workspaceLifecycle.session.value.workspaceId
      ) {
        releases.push(releaseWorkspaceHandle(handle, owner.designTool))
      }
    }
    await Promise.all(releases)
  }

  const releaseWorkspaceHandleAfterFlow = (
    workspaceHandle: string,
    designTool: DesignTool,
  ): void => {
    void releaseWorkspaceHandle(workspaceHandle, designTool)
  }

  const completeWorkspaceCreation = async (): Promise<void> => {
    const creationId = lastWorkspaceCreationId.value
    if (!creationId) return
    await getDesktopApi().productCommands.execute({
      command: 'workspace.completeCreation',
      payload: { creationId },
    })
    lastWorkspaceCreationId.value = ''
  }

  /**
   * Wait until the desktop runtime bridge is available.
   */
  const ensureApiReady = async (
    options: { keepLoading?: boolean; quiet?: boolean } = {},
  ): Promise<boolean> => {
    runtimeBackendConnecting.value = true
    runtimeBackendTitle.value = 'Preparing your workspace'
    runtimeBackendSubtitle.value =
      'First load or restoring your project may take a moment'
    try {
      getDesktopApi()
      return true
    } catch {
      if (!options.quiet) {
        showToast({
          severity: 'error',
          summary: ui('Desktop runtime unavailable'),
          detail: ui(
            'The desktop runtime bridge is not available. Restart the application and try again.',
          ),
          life: 8000,
        })
      }
      return false
    } finally {
      if (!options.keepLoading) {
        runtimeBackendConnecting.value = false
      }
    }
  }

  type WorkspaceAffinityResult =
    | { action: 'focused' }
    | { action: 'proceed'; previousPath: string | null }

  const resolveWorkspaceWindowAffinity = async (
    path: string,
  ): Promise<WorkspaceAffinityResult> => {
    try {
      const desktopApi = getDesktopApi()
      if (typeof desktopApi.workspace.openOrFocus !== 'function') {
        return { action: 'proceed', previousPath: null }
      }
      const result = await desktopApi.workspace.openOrFocus(path)
      if (result?.action === 'focused') {
        return { action: 'focused' }
      }
      return {
        action: 'proceed',
        previousPath:
          typeof result?.previousPath === 'string' && result.previousPath
            ? normalizePath(result.previousPath)
            : null,
      }
    } catch (error) {
      console.error('Failed to resolve workspace window affinity:', error)
      return { action: 'proceed', previousPath: null }
    }
  }

  const bindWorkspaceWindow = async (path: string): Promise<void> => {
    try {
      const desktopApi = getDesktopApi()
      if (typeof desktopApi.workspace.bindWindow !== 'function') return
      await desktopApi.workspace.bindWindow(path)
    } catch (error) {
      console.error('Failed to bind workspace window:', error)
    }
  }

  const unbindWorkspaceWindow = async (path?: string): Promise<void> => {
    try {
      const desktopApi = getDesktopApi()
      if (typeof desktopApi.workspace.unbindWindow !== 'function') return
      await desktopApi.workspace.unbindWindow(path)
    } catch (error) {
      console.error('Failed to unbind workspace window:', error)
    }
  }

  /**
   * 反序列化项目：将 ISO 字符串转换回 Date
   */
  const deserializeProject = (serialized: SerializedProject): Project => {
    return {
      ...serialized,
      lastOpened: new Date(serialized.lastOpened),
    }
  }

  /**
   * 检查路径是否仍然指向一个可识别的 ECOS 项目目录
   */
  const isProjectValid = async (path: string): Promise<boolean> => {
    try {
      const desktopApi = getDesktopApi()
      return await desktopApi.workspace.isProjectDirectory(path)
    } catch (error) {
      console.error(`Failed to check path existence: ${path}`, error)
      return false
    }
  }

  const registerProjectRoot = (
    path: string,
    owner: number | null = null,
  ): Promise<string | null> =>
    enqueueProjectRootMutation(async () => {
      try {
        const desktopApi = getDesktopApi()
        const canonicalPath = await desktopApi.workspace.registerProjectRoot(path)
        activeProjectRootOwner = owner
        return normalizePath(canonicalPath)
      } catch (error) {
        console.error('Failed to register project root permission:', error)
        return null
      }
    })

  const registerProjectManagedReadScope = (
    workspacePath: string,
    explicitProjectContext?: ProjectRouteContext | null,
  ): Promise<ProjectRouteContext | null> =>
    enqueueProjectRootMutation(async () => {
      let projectContext: ProjectRouteContext | null = null
      try {
        projectContext =
          explicitProjectContext ??
          (await resolveProjectRouteContextForWorkspace(workspacePath))
        if (!projectContext) return null

        const desktopApi = getDesktopApi()
        await desktopApi.workspace.registerProjectReadRoot(projectContext.projectRoot)
      } catch (error) {
        console.warn('Failed to register managed project read scope:', error)
      }
      return projectContext
    })

  const rememberProjectInBackgroundStore = (projectRoot: string): void => {
    try {
      if (!getActivePinia()) return
      useBackgroundOperationStore().rememberProject(projectRoot)
    } catch {
      // Ignore when Pinia or the background operation store is unavailable in tests.
    }
  }

  const rememberManagedProjectForWorkspace = async (
    workspacePath: string,
    projectContext: ProjectRouteContext | null | undefined,
    lastOpened: Date,
    designTool: DesignTool,
  ): Promise<void> => {
    try {
      const explicitRoot = projectContext?.projectRoot
        ? normalizePath(projectContext.projectRoot)
        : ''
      let manifest: ProjectManifest | null = null
      if (explicitRoot) {
        manifest = await readProjectManagementManifest(explicitRoot).catch(() => null)
      } else {
        manifest = await discoverProjectForWorkspace(workspacePath).catch(() => null)
      }
      const projectRoot = manifest?.root_path
        ? normalizePath(manifest.root_path)
        : explicitRoot
      if (!projectRoot) return

      if (manifest) {
        await rememberProjectHistoryFromManifest(manifest, projectRoot, lastOpened)
      } else {
        await rememberProjectHistoryEntry({
          id: projectRoot,
          name:
            projectContext?.projectName?.trim() ||
            workspaceNameFromPath(projectRoot) ||
            'project',
          path: projectRoot,
          lastOpened,
          projectType: designTool,
        })
      }
      rememberProjectInBackgroundStore(projectRoot)
    } catch (error) {
      console.warn('Failed to remember managed project history entry:', error)
    }
  }

  const clearProjectRoot = (): Promise<void> =>
    enqueueProjectRootMutation(async () => {
      try {
        const desktopApi = getDesktopApi()
        await desktopApi.workspace.clearProjectRoot()
        activeProjectRootOwner = null
      } catch (error) {
        console.error('Failed to clear project root permission:', error)
      }
    })

  const persistCurrentProjectPath = (
    path: string,
    owner: number | null = null,
  ): Promise<void> =>
    enqueueCurrentProjectPathMutation(async () => {
      await setSetting('current_project_path', normalizePath(path))
      activeCurrentProjectPathOwner = owner
    })

  const clearCurrentProjectPath = (): Promise<void> =>
    enqueueCurrentProjectPathMutation(async () => {
      await deleteSetting('current_project_path')
      activeCurrentProjectPathOwner = null
    })

  /** Only clear the shared hint when it still points at the path this window closed. */
  const clearCurrentProjectPathIfMatches = (path: string): Promise<void> =>
    enqueueCurrentProjectPathMutation(async () => {
      const saved = await getSetting<string>('current_project_path')
      if (saved && normalizePath(saved) === normalizePath(path)) {
        await deleteSetting('current_project_path')
      }
      activeCurrentProjectPathOwner = null
    })

  const rollbackProjectRoot = (owner: number): Promise<void> =>
    enqueueProjectRootMutation(async () => {
      if (activeProjectRootOwner !== owner) return
      try {
        const desktopApi = getDesktopApi()
        const committedPath = currentProject.value?.path
        if (committedPath) {
          await desktopApi.workspace.registerProjectRoot(committedPath)
        } else {
          await desktopApi.workspace.clearProjectRoot()
        }
        activeProjectRootOwner = null
      } catch (error) {
        console.error('Failed to restore project root permission:', error)
      }
    })

  const restoreActiveWorkspaceFileScope = (): Promise<void> =>
    enqueueProjectRootMutation(async () => {
      const workspacePath = currentProject.value?.path
      if (!workspacePath) return
      try {
        const api = getDesktopApi()
        await api.workspace.registerProjectRoot(workspacePath)
        activeProjectRootOwner = null
        const context = await resolveProjectRouteContextForWorkspace(workspacePath)
        if (context) await api.workspace.registerProjectReadRoot(context.projectRoot)
      } catch (error) {
        console.warn('Failed to restore the active Workspace file scope.', error)
      }
    })

  const rollbackCurrentProjectPath = (owner: number): Promise<void> =>
    enqueueCurrentProjectPathMutation(async () => {
      if (activeCurrentProjectPathOwner !== owner) return
      try {
        const committedPath = currentProject.value?.path
        if (committedPath) {
          await setSetting('current_project_path', normalizePath(committedPath))
        } else {
          await deleteSetting('current_project_path')
        }
        activeCurrentProjectPathOwner = null
      } catch (error) {
        console.error('Failed to restore current project path:', error)
      }
    })

  /**
   * loadRecentProjects 从本地加载最近项目，并异步标记 workspace 识别状态。
   *
   * 设计原则：
   * - **不自动删除**任何记录（避免因权限/网络等临时问题导致误删）
   * - 通过 `project.workspaceRecognized` 标记当前路径是否仍像一个 ECOS workspace，供 UI 做差异化展示
   * - 用户可通过 `removeRecentProject()` 手动移除不需要的条目
   */
  const loadRecentProjects = async () => {
    const restoreSequence = openProjectRequestSequence
    const canRestore = () =>
      restoreSequence === openProjectRequestSequence && !currentProject.value
    try {
      const savedProjects = await getSetting<SerializedProject[]>('recent_projects')
      const projects =
        savedProjects && savedProjects.length > 0
          ? savedProjects.map(deserializeProject)
          : []

      if (projects.length > 0) {
        // 1. 先反序列化并立即展示（workspaceRecognized 初始为 undefined，表示检测中）
        recentProjects.value = projects

        // 2. 异步并行检测 workspace 识别状态（不阻塞 UI 首屏渲染）
        const checks = projects.map(async (project) => {
          project.workspaceRecognized = await isProjectValid(project.path)
          project.committedFreshness = recentProjectFreshness(
            project.workspaceRecognized,
            project.committedRevision,
          )
        })
        await Promise.all(checks)

        // 3. 触发响应式更新
        recentProjects.value = [...projects]
      }

      // 4. Restore only when this window is still bound in the main-process
      // registry. Never steal another window's project via the shared
      // current_project_path hint or "first recent project" fallback.
      if (currentProject.value) return

      await router.isReady()
      const onWorkspaceRoute = router.currentRoute.value.path.startsWith('/workspace')

      const desktopApi = getDesktopApi()
      const boundPath =
        typeof desktopApi.workspace.getBoundPath === 'function'
          ? await desktopApi.workspace.getBoundPath()
          : null
      if (!canRestore()) return
      if (!boundPath) {
        if (onWorkspaceRoute) {
          await router.replace('/')
        }
        return
      }

      const normalizedBoundPath = normalizePath(boundPath)
      const restored =
        recentProjects.value.find(
          (p) =>
            normalizePath(p.path) === normalizedBoundPath &&
            p.workspaceRecognized !== false,
        ) ??
        ({
          id: normalizedBoundPath,
          name: workspaceNameFromPath(normalizedBoundPath),
          path: normalizedBoundPath,
          lastOpened: new Date(),
        } satisfies Project)

      const affinity = await resolveWorkspaceWindowAffinity(normalizedBoundPath)
      if (!canRestore()) return
      if (affinity.action === 'focused') {
        if (onWorkspaceRoute) {
          await router.replace('/')
        }
        return
      }

      const session = workspaceLifecycle.beginSession({
        projectRoot: normalizedBoundPath,
      })
      const restoredDesignTool = restored.designTool ?? 'backend'
      const isRestoring = () =>
        canRestore() && workspaceLifecycle.isCurrentSession(session.sessionId)
      let pending: PendingWorkspaceOpen | undefined
      let committed = false
      try {
        if (!(await ensureApiReady({ quiet: !onWorkspaceRoute }))) {
          workspaceLifecycle.failSession(session.sessionId)
          return
        }
        if (!isRestoring()) return
        workspaceLifecycle.setSessionLoading(session.sessionId)
        pending = {
          path: normalizedBoundPath,
          designTool: restoredDesignTool,
          handle: '',
        }
        const response = await loadPendingWorkspace(pending)
        if (response.response === 'success') {
          const workspaceId = pending.handle
          if (!isRestoring()) return
          const resolvedPath = normalizePath(
            response.data.directory || normalizedBoundPath,
          )
          const canonicalProjectRoot = await registerProjectRoot(resolvedPath)
          if (!isRestoring()) return
          if (!canonicalProjectRoot) {
            workspaceLifecycle.failSession(session.sessionId)
            if (onWorkspaceRoute) {
              await router.replace('/')
            }
            return
          }
          const routeProjectRoot = asString(router.currentRoute.value.query.projectRoot)
          await registerProjectManagedReadScope(
            canonicalProjectRoot,
            routeProjectRoot ? { projectRoot: routeProjectRoot } : undefined,
          )
          if (!isRestoring()) return
          await bindWorkspaceWindow(canonicalProjectRoot)
          if (!isRestoring()) return
          currentProject.value = {
            ...restored,
            path: canonicalProjectRoot,
            designTool: restoredDesignTool,
          }
          workspaceLifecycle.activateSession(session.sessionId, {
            workspaceId,
            projectRoot: canonicalProjectRoot,
            workspaceRevision: response.data.workspaceRevision,
          })
          committed = true
          connectRuntimeEvents(workspaceId, restoredDesignTool, session.sessionId)
          await updateWindowTitle(restored.name)
        } else if (isRestoring()) {
          workspaceLifecycle.failSession(session.sessionId)
          if (onWorkspaceRoute) {
            await router.replace('/')
          }
        }
      } catch (error) {
        if (!isRestoring()) return
        workspaceLifecycle.failSession(session.sessionId)
        console.error('Failed to reload workspace after restore:', error)
        if (onWorkspaceRoute) {
          const snapshotOpenError = classifyWorkspaceOpenError(error)
          if (snapshotOpenError) {
            const { requestSnapshotOpenRecovery } = useSnapshotOpenRecovery()
            requestSnapshotOpenRecovery({
              code: snapshotOpenError,
              detail: error instanceof Error ? error.message : String(error),
              directory: normalizedBoundPath,
              retry: () => openProject(restored),
            })
          }
          await router.replace('/')
        }
      } finally {
        if (pending) await finishWorkspaceOpen(pending, committed)
        if (
          restoreSequence !== openProjectRequestSequence &&
          workspaceLifecycle.session.value.state !== 'active'
        ) {
          workspaceLifecycle.failSession(session.sessionId)
        }
      }
    } catch (error) {
      console.error('Load recent projects error:', error)
    }
  }

  /**
   * 从最近项目列表中移除指定项目（用户主动操作）
   */
  const removeRecentProject = async (projectId: string) => {
    recentProjects.value = recentProjects.value.filter((p) => p.id !== projectId)
    const serialized = recentProjects.value.map(serializeProject)
    await setSetting('recent_projects', serialized)
  }

  const openProject = async (
    project?: Project,
    options: {
      designTool?: DesignTool
      projectContext?: ProjectRouteContext | null
      quiet?: boolean
      shouldActivate?: () => boolean
    } = {},
  ) => {
    const quiet = Boolean(options.quiet)
    const openProjectRequestId = ++openProjectRequestSequence
    const isLatestOpenProjectRequest = () =>
      openProjectRequestId === openProjectRequestSequence
    let openTargetPath = ''
    const previousWorkspaceHandle =
      workspaceLifecycle.session.value.state === 'active'
        ? workspaceLifecycle.session.value.workspaceId
        : ''
    const previousDesignTool = currentProject.value?.designTool ?? 'backend'
    let pending: PendingWorkspaceOpen | undefined
    let candidateWorkspaceCommitted = false
    let candidateProjectPathPersisted = false
    let candidateProjectRootRegistered = false
    let claimedAffinityPath: string | null = null
    let previousAffinityPath: string | null = null
    let sessionId: string | null = null
    try {
      let selectedPath: string | null = null

      if (project) {
        selectedPath = project.path
      } else {
        // 1. 弹出文件夹选择对话框
        selectedPath = await getDesktopApi().dialog.pickDirectory({
          title: 'Select ECOS Studio Project Directory',
          ...(options.designTool === 'frontend' && { frontendWorkspace: true }),
        })
        if (!isLatestOpenProjectRequest()) return false
        if (!selectedPath) return false
      }
      openTargetPath = selectedPath

      if (!(await isProjectValid(selectedPath))) {
        if (!isLatestOpenProjectRequest()) return false
        if (!quiet) {
          showToast({
            severity: 'error',
            summary: ui('Not an ECOS Workspace'),
            detail: ui('Please select a directory created by ECOS Studio.'),
          })
        }
        return false
      }
      if (!isLatestOpenProjectRequest()) return false

      const normalizedSelectedPath = normalizePath(selectedPath)
      const recentProject = recentProjects.value.find(
        (candidate) => normalizePath(candidate.path) === normalizedSelectedPath,
      )
      const requestedDesignTool =
        options.designTool ??
        project?.designTool ??
        recentProject?.designTool ??
        'backend'
      if (
        currentProject.value &&
        normalizePath(currentProject.value.path) === normalizedSelectedPath &&
        (currentProject.value.designTool ?? 'backend') === requestedDesignTool
      ) {
        return true
      }

      const affinity = await resolveWorkspaceWindowAffinity(normalizedSelectedPath)
      if (affinity.action === 'focused') {
        return false
      }
      claimedAffinityPath = normalizedSelectedPath
      previousAffinityPath = affinity.previousPath
      if (!isLatestOpenProjectRequest()) return false

      const preserveExistingSession = Boolean(currentProject.value)
      let session: WorkspaceSession | null = null
      const ensureOpenSession = (projectRoot: string): WorkspaceSession => {
        if (session) return session
        const nextSession = workspaceLifecycle.beginSession({ projectRoot })
        session = nextSession
        sessionId = nextSession.sessionId
        return nextSession
      }
      if (!currentProject.value) {
        session = workspaceLifecycle.beginSession({
          projectRoot: normalizedSelectedPath,
        })
        sessionId = session.sessionId
      }

      runtimeBackendTitle.value = 'Loading your workspace'
      runtimeBackendSubtitle.value =
        'Opening project data and preparing the workspace view'
      runtimeBackendConnecting.value = true

      if (!(await ensureApiReady({ keepLoading: true, quiet }))) {
        if (!isLatestOpenProjectRequest()) return false
        if (sessionId) workspaceLifecycle.failSession(sessionId)
        return false
      }
      if (!isLatestOpenProjectRequest()) return false

      runtimeBackendTitle.value = 'Loading your workspace'
      runtimeBackendSubtitle.value =
        'Opening project data and preparing the workspace view'
      if (session) workspaceLifecycle.setSessionLoading(session.sessionId)

      if (!isLatestOpenProjectRequest()) return false

      if (!preserveExistingSession) {
        const activeSession = ensureOpenSession(normalizedSelectedPath)
        workspaceLifecycle.setSessionLoading(activeSession.sessionId)
      }

      // 3. Load project state through the selected persistent RPC runtime.
      pending = { path: selectedPath, designTool: requestedDesignTool, handle: '' }
      const response = await loadPendingWorkspace(pending)
      if (!isLatestOpenProjectRequest()) return false
      if (session && !workspaceLifecycle.isCurrentSession(session.sessionId)) return false
      if (response.response === 'success') {
        const resolvedPath = normalizePath(response.data.directory || selectedPath)
        const canonicalProjectRoot = await registerProjectRoot(
          resolvedPath,
          openProjectRequestId,
        )
        candidateProjectRootRegistered = Boolean(canonicalProjectRoot)
        if (!isLatestOpenProjectRequest()) return false
        if (session && !workspaceLifecycle.isCurrentSession(session.sessionId))
          return false
        if (!canonicalProjectRoot) {
          if (session) workspaceLifecycle.failSession(session.sessionId)
          if (!quiet) {
            showToast({
              severity: 'error',
              summary: ui('Permission Setup Failed'),
              detail: ui(
                'The project directory could not be registered for local file access.',
              ),
            })
          }
          return false
        }
        const resolvedProjectContext = await registerProjectManagedReadScope(
          canonicalProjectRoot,
          options.projectContext,
        )
        if (!isLatestOpenProjectRequest()) return false
        if (session && !workspaceLifecycle.isCurrentSession(session.sessionId))
          return false

        const existingProject = recentProjects.value.find(
          (p) => normalizePath(p.path) === resolvedPath,
        )
        const fallbackName = workspaceNameFromPath(resolvedPath)
        const resolvedName = project?.name || existingProject?.name || fallbackName

        const loadedProject: Project = {
          id: canonicalProjectRoot,
          name: resolvedName,
          path: canonicalProjectRoot,
          designTool: requestedDesignTool,
          lastOpened: new Date(),
        }

        if (options.shouldActivate && !options.shouldActivate()) {
          if (sessionId) workspaceLifecycle.failSession(sessionId)
          if (
            requestedDesignTool === 'backend' &&
            isFlowExecutionActiveForWorkspace(loadedProject.path)
          ) {
            void finishWorkspaceOpen(pending, false)
            pending = undefined
          }
          await addToRecent(loadedProject)
          await rememberManagedProjectForWorkspace(
            canonicalProjectRoot,
            resolvedProjectContext,
            loadedProject.lastOpened,
            requestedDesignTool,
          )
          return true
        }

        // 持久化当前项目路径，以便 reload 后恢复
        await persistCurrentProjectPath(loadedProject.path, openProjectRequestId)
        candidateProjectPathPersisted = true
        if (!isLatestOpenProjectRequest()) return false
        if (session && !workspaceLifecycle.isCurrentSession(session.sessionId))
          return false

        if (claimedAffinityPath && claimedAffinityPath !== canonicalProjectRoot) {
          await unbindWorkspaceWindow(claimedAffinityPath)
          if (!isLatestOpenProjectRequest()) return false
        }
        await bindWorkspaceWindow(canonicalProjectRoot)
        if (!isLatestOpenProjectRequest()) return false
        claimedAffinityPath = null
        const activeSession = ensureOpenSession(canonicalProjectRoot)
        workspaceLifecycle.setSessionLoading(activeSession.sessionId)
        currentProject.value = loadedProject

        // 建立 runtime event 连接
        const workspaceId = pending.handle
        workspaceLifecycle.activateSession(activeSession.sessionId, {
          workspaceId,
          projectRoot: canonicalProjectRoot,
          workspaceRevision: response.data.workspaceRevision,
        })
        candidateWorkspaceCommitted = true
        connectRuntimeEvents(workspaceId, requestedDesignTool, activeSession.sessionId)

        if (previousWorkspaceHandle !== workspaceId) {
          releaseWorkspaceHandleAfterFlow(previousWorkspaceHandle, previousDesignTool)
        }

        // 更新窗口标题
        await updateWindowTitle(loadedProject.name)

        // 添加到最近项目列表（包含路径标准化和持久化）
        await addToRecent(loadedProject)
        await rememberManagedProjectForWorkspace(
          canonicalProjectRoot,
          resolvedProjectContext,
          loadedProject.lastOpened,
          requestedDesignTool,
        )

        return isLatestOpenProjectRequest()
      } else {
        if (sessionId) workspaceLifecycle.failSession(sessionId)
        console.error('Failed to load project:', response.message)
        if (!quiet) {
          showToast({
            severity: 'error',
            summary: ui('Failed to Open Project'),
            detail: response.message?.join('; ') || 'Unknown error',
          })
        }
        return false
      }
    } catch (error) {
      if (sessionId) workspaceLifecycle.failSession(sessionId)
      if (!isLatestOpenProjectRequest()) return false
      console.error('Open project error:', error)
      const snapshotOpenError = classifyWorkspaceOpenError(error)
      if (snapshotOpenError && openTargetPath && !quiet) {
        const { requestSnapshotOpenRecovery } = useSnapshotOpenRecovery()
        requestSnapshotOpenRecovery({
          code: snapshotOpenError,
          detail: error instanceof Error ? error.message : String(error),
          directory: openTargetPath,
          // `project` is undefined for picker-driven opens; retry the resolved
          // directory instead of asking the user to pick it again.
          retry: () =>
            openProject(
              project ?? {
                id: openTargetPath,
                name: workspaceNameFromPath(openTargetPath),
                path: openTargetPath,
                lastOpened: new Date(),
              },
              options,
            ),
        })
        return false
      }
      if (!quiet) {
        showToast({
          severity: 'error',
          summary: ui('Failed to Open Project'),
          detail: String(error),
        })
      }
      return false
    } finally {
      if (!candidateWorkspaceCommitted) {
        if (sessionId && !isLatestOpenProjectRequest())
          workspaceLifecycle.failSession(sessionId)
        if (claimedAffinityPath && claimedAffinityPath !== currentProject.value?.path) {
          await unbindWorkspaceWindow(claimedAffinityPath)
          if (previousAffinityPath && isLatestOpenProjectRequest()) {
            await bindWorkspaceWindow(previousAffinityPath)
          }
        }
        if (candidateProjectRootRegistered) {
          await rollbackProjectRoot(openProjectRequestId)
        }
        if (candidateProjectPathPersisted) {
          await rollbackCurrentProjectPath(openProjectRequestId)
        }
      }
      if (pending) await finishWorkspaceOpen(pending, candidateWorkspaceCommitted)
      if (isLatestOpenProjectRequest()) {
        runtimeBackendConnecting.value = false
      }
    }
  }

  /**
   * 新建项目 - 支持 Wizard 配置
   * @param config 项目配置（来自向导）
   */
  const newProject = async (
    config?: WorkspaceConfig,
    options: { shouldActivate?: () => boolean } = {},
  ) => {
    if (activeWorkspaceCreationRequest) {
      lastWorkspaceCreationError.value =
        'A workspace creation request is already in progress.'
      return false
    }
    activeWorkspaceCreationRequest = true
    lastWorkspaceCreationError.value = ''
    lastWorkspaceCreationId.value = ''
    const previousWorkspaceHandle =
      workspaceLifecycle.session.value.state === 'active'
        ? workspaceLifecycle.session.value.workspaceId
        : ''
    const previousWorkspacePath = currentProject.value?.path
    const previousDesignTool = currentProject.value?.designTool ?? 'backend'
    let sessionId: string | null = null
    let replacement: WorkspaceDirectoryReplacement | null = null
    let committedReplacement = false
    let candidateWorkspaceCommitted = false
    let candidateWorkspaceHandle = ''
    let candidateDesignTool: DesignTool = config?.designTool ?? 'backend'
    let claimedCreatePath: string | null = null
    let previousCreatePath: string | null = null
    let selectedPath = ''
    let existedBeforeCreate = false
    let usedDirectoryReplacement = false
    let candidateWorkspaceSucceeded = false
    let candidateCreationCompleted = false
    const candidateRootOwner = ++openProjectRequestSequence
    const isLatestCreation = () => candidateRootOwner === openProjectRequestSequence
    let candidateProjectPathPersisted = false
    let candidateProjectRootRegistered = false
    const restoreReplacement = async () => {
      if (!replacement || committedReplacement) return
      const desktopApi = getDesktopApi()
      await desktopApi.workspace.restoreProjectDirectoryReplacement(replacement.id)
      replacement = null
    }
    const finalizeReplacement = async () => {
      if (!replacement) return
      const desktopApi = getDesktopApi()
      await desktopApi.workspace.finalizeProjectDirectoryReplacement(replacement.id)
      committedReplacement = true
      replacement = null
    }
    const discardFailedCreateIfNeeded = async () => {
      // Backend failures keep journaled partial directories for explicit recovery.
      if (
        candidateDesignTool === 'backend' ||
        !selectedPath ||
        existedBeforeCreate ||
        usedDirectoryReplacement ||
        candidateWorkspaceCommitted ||
        candidateWorkspaceSucceeded
      ) {
        return
      }
      try {
        const desktopApi = getDesktopApi()
        await desktopApi.workspace.discardFailedWorkspaceCreate(selectedPath)
      } catch (cleanupError) {
        console.error('Failed to discard incomplete workspace create:', cleanupError)
      }
    }
    try {
      runtimeBackendTitle.value = 'Creating your workspace'
      runtimeBackendSubtitle.value =
        'Writing project files and preparing the workspace view'
      runtimeBackendConnecting.value = true

      if (config) {
        // 使用向导提供的配置
        selectedPath = normalizePath(config.directory)
      } else {
        // 回退到旧的文件选择方式
        const result = await pickDirectory('Select New Project Save Location')

        if (!result) return false
        selectedPath = result
      }

      if (!isLatestCreation()) return false
      selectedPath = normalizePath(selectedPath)
      if (
        config?.replaceExistingWorkspace &&
        isFlowExecutionActiveForWorkspace(selectedPath)
      ) {
        lastWorkspaceCreationError.value =
          'Cannot update a workspace while its flow is running. Wait for it to finish, or create another Workspace for a parallel comparison.'
        showToast({
          severity: 'warn',
          summary: ui('Workspace Update Unavailable'),
          detail: lastWorkspaceCreationError.value,
          life: 5000,
        })
        return false
      }
      if (
        !config?.replaceExistingWorkspace &&
        currentProject.value &&
        normalizePath(currentProject.value.path) === selectedPath
      ) {
        return true
      }
      // Backend workspace updates — under either backup option — converge on
      // ECC's in-place update; only Frontend workspaces still use the Electron
      // directory-replacement journal below.
      const updatesCurrentBackendWorkspace = Boolean(
        config?.replaceExistingWorkspace &&
        (config.designTool ?? 'backend') === 'backend' &&
        currentProject.value &&
        normalizePath(currentProject.value.path) === selectedPath &&
        workspaceLifecycle.session.value.workspaceId,
      )
      if (updatesCurrentBackendWorkspace) {
        existedBeforeCreate = true
        if (!(await ensureApiReady({ keepLoading: true }))) {
          lastWorkspaceCreationError.value =
            'The desktop runtime is unavailable. Restart the application and try again.'
          return false
        }
        if (!isLatestCreation()) return false
        runtimeBackendTitle.value = 'Updating your workspace'
        runtimeBackendSubtitle.value = 'Committing the revised engineering specification'
        runtimeBackendConnecting.value = true
        const expectedWorkspaceRevision =
          config?.updateBaseline?.revision ??
          workspaceLifecycle.session.value.workspaceRevision
        if (!Number.isInteger(expectedWorkspaceRevision)) {
          throw new Error('The current Workspace revision is unavailable.')
        }
        const currentWorkspaceHandle = workspaceLifecycle.session.value.workspaceId
        const parameterDisplayIndex = await loadWorkspaceParameterDisplayIndex()
        const draft = backendWorkspaceOptions(
          config!,
          selectedPath,
          parameterDisplayIndex,
        )
        if (config?.updateBaseline) {
          // Update retains its PDK; the manual resource lists in the wizard are for display.
          delete draft.eccPdkConfig
          const before = backendWorkspaceOptions(
            { ...config, parameters: config.updateBaseline.parameters },
            selectedPath,
            parameterDisplayIndex,
          ).workspaceSpec.parameters as Record<string, unknown>
          const after = draft.workspaceSpec.parameters as Record<string, unknown>
          draft.workspaceSpec.parameters = Object.fromEntries(
            Object.entries(after).filter(
              ([key, value]) => JSON.stringify(before[key]) !== JSON.stringify(value),
            ),
          )
        }
        if (!isLatestCreation()) return false
        const updated = await updateWorkspaceApi(
          draft,
          currentWorkspaceHandle,
          expectedWorkspaceRevision!,
          { retainBackup: config!.keepReplacementBackup === true },
        )
        if (
          !('workspaceRevision' in updated) ||
          typeof updated.workspaceRevision !== 'number'
        ) {
          throw new Error('Workspace update did not return a revision.')
        }
        if (!isLatestCreation()) return false
        const updatedSession = workspaceLifecycle.beginSession({
          projectRoot: selectedPath,
        })
        workspaceLifecycle.setSessionLoading(updatedSession.sessionId)
        workspaceLifecycle.activateSession(updatedSession.sessionId, {
          projectRoot: selectedPath,
          workspaceId: currentWorkspaceHandle,
          workspaceRevision: updated.workspaceRevision,
        })
        connectRuntimeEvents(currentWorkspaceHandle, 'backend', updatedSession.sessionId)
        workspaceLifecycle.invalidate('all', {
          reason: 'workspace-updated',
          sessionId: updatedSession.sessionId,
        })
        runtimeBackendConnecting.value = false
        showToast({
          severity: 'success',
          summary: ui('Workspace Updated'),
          detail: ui('The engineering specification was committed.'),
          life: 4000,
        })
        return true
      }
      const createAffinity = await resolveWorkspaceWindowAffinity(selectedPath)
      if (createAffinity.action === 'focused') {
        lastWorkspaceCreationError.value =
          'The workspace is already open in another window.'
        return false
      }
      claimedCreatePath = selectedPath
      previousCreatePath = createAffinity.previousPath
      if (!isLatestCreation()) return false

      let creationConfig = config
      // Frontend workspace replacement keeps the Electron replacement-journal
      // path unchanged; backend updates (both backup options) already returned
      // via the ECC in-place update above, so no backend journal is prepared.
      if (config?.replaceExistingWorkspace && creationConfig?.designTool === 'frontend') {
        if (
          !config.keepReplacementBackup &&
          frontendInputsRequireBackup(config, selectedPath)
        ) {
          throw new Error(
            'The selected RTL inputs are inside the workspace being replaced. Choose Keep Backup or select source files outside this workspace before updating it.',
          )
        }
        const desktopApi = getDesktopApi()
        const registeredParent = await registerProjectRoot(
          workspaceParentPath(selectedPath),
          candidateRootOwner,
        )
        candidateProjectRootRegistered = Boolean(registeredParent)
        if (!registeredParent) {
          throw new Error('Failed to register workspace parent directory')
        }
        if (!isLatestCreation()) return false
        replacement =
          await desktopApi.workspace.prepareProjectDirectoryReplacement(selectedPath)
        if (replacement) {
          usedDirectoryReplacement = true
          replacement = {
            id: replacement.id,
            targetPath: normalizePath(replacement.targetPath),
            backupPath: normalizePath(replacement.backupPath),
          }
          creationConfig = rewriteWorkspaceConfigPathsForReplacement(
            config,
            replacement.targetPath,
            replacement.backupPath,
          )
          selectedPath = normalizePath(replacement.targetPath)
        } else {
          selectedPath = normalizePath(selectedPath)
        }
        if (claimedCreatePath !== selectedPath) {
          await unbindWorkspaceWindow(claimedCreatePath)
          const replacementAffinity = await resolveWorkspaceWindowAffinity(selectedPath)
          if (replacementAffinity.action === 'focused') {
            claimedCreatePath = null
            previousCreatePath = null
            lastWorkspaceCreationError.value =
              'The workspace is already open in another window.'
            return false
          }
          claimedCreatePath = selectedPath
          previousCreatePath = replacementAffinity.previousPath
        }
      }

      if (!isLatestCreation()) {
        await restoreReplacement()
        return false
      }
      if (!(await ensureApiReady({ keepLoading: true }))) {
        await restoreReplacement()
        lastWorkspaceCreationError.value =
          'The desktop runtime is unavailable. Restart the application and try again.'
        return false
      }

      runtimeBackendTitle.value = 'Creating your workspace'
      runtimeBackendSubtitle.value =
        'Writing project files and preparing the workspace view'

      const desktopApiForCreate = getDesktopApi()
      existedBeforeCreate = await desktopApiForCreate.workspace.pathExists(selectedPath)
      if (!isLatestCreation()) {
        await restoreReplacement()
        return false
      }

      // 3. Create the workspace through the selected persistent RPC runtime.
      const designTool = creationConfig?.designTool ?? 'backend'
      candidateDesignTool = designTool
      let response: Awaited<ReturnType<typeof createWorkspaceApi>>
      if (designTool === 'frontend') {
        response = await createWorkspaceApi(
          frontendWorkspaceOptions(creationConfig, selectedPath),
        )
      } else {
        const parameterDisplayIndex = await loadWorkspaceParameterDisplayIndex()
        if (!isLatestCreation()) return false
        response = await createWorkspaceApi(
          backendWorkspaceOptions(creationConfig!, selectedPath, parameterDisplayIndex),
        )
      }
      if (response.response === 'success') {
        lastWorkspaceCreationId.value = response.data.creationId ?? ''
        candidateWorkspaceSucceeded = true
        candidateWorkspaceHandle = workspaceRuntimeIdFromResponseData(
          response.data,
          designTool,
          selectedPath,
        )
      }
      if (response.response === 'success') {
        const resolvedPath = normalizePath(response.data.directory)
        // A completed background creation still needs history and journal registration,
        // but must not replace the newer foreground file scope.
        const registerRoot = isLatestCreation()
        const canonicalProjectRoot = registerRoot
          ? await registerProjectRoot(resolvedPath, candidateRootOwner)
          : resolvedPath
        candidateProjectRootRegistered = registerRoot && Boolean(canonicalProjectRoot)
        if (!canonicalProjectRoot) {
          await restoreReplacement()
          showToast({
            severity: 'error',
            summary: ui('Permission Setup Failed'),
            detail: ui(
              'The project directory could not be registered for local file access.',
            ),
          })
          lastWorkspaceCreationError.value =
            'The project directory could not be registered for local file access.'
          return false
        }

        if (replacement && config?.keepReplacementBackup) {
          await recordWorkspaceReplacementBackup(replacement, config, showToast)
          committedReplacement = true
          replacement = null
        } else {
          await finalizeReplacement()
        }

        const createdProject = await registerCreatedWorkspace(
          canonicalProjectRoot,
          designTool,
        )
        await completeWorkspaceCreation()
        candidateCreationCompleted = true
        if (!isLatestCreation()) return false

        if (options.shouldActivate && !options.shouldActivate()) {
          showToast({
            severity: 'success',
            summary: ui('Workspace Created'),
            detail: ui('The new Workspace is available in Project Management.'),
            life: 5000,
          })
          return true
        }

        if (claimedCreatePath && claimedCreatePath !== canonicalProjectRoot) {
          await unbindWorkspaceWindow(claimedCreatePath)
          if (!isLatestCreation()) return false
        }
        await persistCurrentProjectPath(createdProject.path, candidateRootOwner)
        candidateProjectPathPersisted = true
        if (!isLatestCreation()) return false
        await bindWorkspaceWindow(canonicalProjectRoot)
        if (!isLatestCreation()) return false
        claimedCreatePath = null
        const createdSession = workspaceLifecycle.beginSession({
          projectRoot: canonicalProjectRoot,
        })
        sessionId = createdSession.sessionId
        workspaceLifecycle.setSessionLoading(createdSession.sessionId)
        currentProject.value = createdProject

        // 建立 runtime event 连接
        const workspaceId = workspaceRuntimeIdFromResponseData(
          response.data,
          designTool,
          canonicalProjectRoot,
        )
        workspaceLifecycle.activateSession(createdSession.sessionId, {
          workspaceId,
          projectRoot: canonicalProjectRoot,
          workspaceRevision: response.data.workspaceRevision,
        })
        candidateWorkspaceCommitted = true
        workspaceLifecycle.invalidate(['flow', 'parameters'], {
          sessionId: createdSession.sessionId,
          reason: 'workspace-created',
        })
        connectRuntimeEvents(workspaceId, designTool, createdSession.sessionId, {
          allowDirectoryFallback: !usedDirectoryReplacement,
        })

        if (previousWorkspaceHandle && previousWorkspaceHandle !== workspaceId) {
          releaseWorkspaceHandleAfterFlow(previousWorkspaceHandle, previousDesignTool)
        }

        // 更新窗口标题
        await updateWindowTitle(createdProject.name)

        return isLatestCreation()
      } else {
        await restoreReplacement()
        await discardFailedCreateIfNeeded()
        if (sessionId) workspaceLifecycle.failSession(sessionId)
        const error = response.message?.join('; ') || 'Unknown error'
        lastWorkspaceCreationError.value = error
        console.error('Failed to create project:', response.message)
        showToast({
          severity: 'error',
          summary: ui('Failed to Create Project'),
          detail: error,
        })
        return false
      }
    } catch (error) {
      if (replacement && !committedReplacement) {
        try {
          await restoreReplacement()
        } catch (restoreError) {
          console.error('Failed to restore workspace replacement backup:', restoreError)
        }
      }
      await discardFailedCreateIfNeeded()
      if (sessionId) workspaceLifecycle.failSession(sessionId)
      lastWorkspaceCreationError.value =
        error instanceof Error ? error.message : String(error)
      console.error('New project error:', error)
      showToast({
        severity: 'error',
        summary: config?.replaceExistingWorkspace
          ? ui('Failed to Update Workspace')
          : ui('Failed to Create Project'),
        detail: String(error),
      })
      return false
    } finally {
      activeWorkspaceCreationRequest = false
      if (lastWorkspaceCreationId.value && !candidateCreationCompleted) {
        void getDesktopApi()
          .productCommands.execute({
            command: 'workspace.failCreation',
            payload: {
              creationId: lastWorkspaceCreationId.value,
              issue:
                lastWorkspaceCreationError.value ||
                'Workspace creation did not finish application registration.',
            },
          })
          .catch((error) =>
            console.warn('Failed to retain Workspace creation recovery state:', error),
          )
      }
      if (!candidateWorkspaceCommitted) {
        if (claimedCreatePath && claimedCreatePath !== currentProject.value?.path) {
          await unbindWorkspaceWindow(claimedCreatePath)
          if (
            isLatestCreation() &&
            previousCreatePath &&
            (!previousWorkspacePath ||
              normalizePath(currentProject.value?.path ?? '') ===
                normalizePath(previousWorkspacePath))
          ) {
            await bindWorkspaceWindow(previousCreatePath)
          }
        }
        if (candidateProjectRootRegistered) {
          await rollbackProjectRoot(candidateRootOwner)
        }
        if (candidateProjectPathPersisted)
          await rollbackCurrentProjectPath(candidateRootOwner)
        if (
          candidateWorkspaceHandle &&
          candidateWorkspaceHandle !== workspaceLifecycle.session.value.workspaceId
        ) {
          await releaseWorkspaceHandle(candidateWorkspaceHandle, candidateDesignTool)
        }
      }
      if (isLatestCreation()) runtimeBackendConnecting.value = false
    }
  }

  const importProject = async () => {
    // 导入可以复用 openProject 的逻辑，或者针对不同格式做特殊处理
    return await openProject()
  }

  /**
   * 生成当前 workspace 的摘要快照（backend 经 runtime overview，frontend 读
   * flow.json/parameters.json）并持久化到 recent_projects。
   * 触发时机：flow 到达终态、进入 Backend Design 列表、关闭 workspace。
   */
  async function snapshotCurrentProject(
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const project = currentProject.value
    if (!project) return

    const projectPath = normalizePath(project.path)
    if (!recentProjects.value.some((p) => normalizePath(p.path) === projectPath)) return

    const snapshot: Partial<Project> = {}

    if ((project.designTool ?? 'backend') === 'backend') {
      try {
        const result = await getDesktopApi().backendWorkspace.getOverview()
        if (!isCurrent()) return
        Object.assign(snapshot, recentProjectSnapshot(result.overview))
      } catch {
        console.warn('Failed to read committed workspace summary')
      }
    } else {
      try {
        const flowData = await readWorkspaceFlowResourceApi()
        if (!isCurrent()) return
        if (isRecord(flowData) && Array.isArray(flowData.steps)) {
          const steps = flowData.steps
          const hasMalformedStep = steps.some(
            (step) =>
              !isRecord(step) ||
              asString(step.name) === undefined ||
              asString(step.state) === undefined,
          )
          if (hasMalformedStep) {
            throw new Error('Malformed flow steps in snapshot payload')
          }

          const completedSteps = steps.filter(
            (s) => asString(s.state) === 'Success',
          ).length
          const totalSteps = steps.length
          const failedStep = steps.find(
            (s) => asString(s.state) === 'Incomplete' || asString(s.state) === 'Invalid',
          )
          const ongoingStep = steps.find((s) => asString(s.state) === 'Ongoing')
          const firstPending = steps.find(
            (s) => asString(s.state) === 'Unstart' || asString(s.state) === 'Pending',
          )

          let status: ProjectStatus = 'not_started'
          if (ongoingStep) status = 'running'
          else if (completedSteps === totalSteps && totalSteps > 0) status = 'success'
          else if (failedStep) status = 'failed'
          else if (completedSteps > 0) status = 'in_progress'

          let totalSeconds = 0
          let hasValidRuntime = false
          for (const step of steps) {
            const runtime = asString(step.runtime)
            if (runtime) {
              const parts = runtime.split(':')
              const numericParts = parts.map((part) =>
                part.trim() === '' ? Number.NaN : Number(part),
              )
              if (numericParts.length === 3 && numericParts.every(Number.isFinite)) {
                totalSeconds +=
                  numericParts[0] * 3600 + numericParts[1] * 60 + numericParts[2]
                hasValidRuntime = true
              }
            }
          }
          const h = Math.floor(totalSeconds / 3600)
          const m = Math.floor((totalSeconds % 3600) / 60)
          const s = totalSeconds % 60
          const totalRuntime = h > 0 ? `${h}h ${m}m` : m > 0 ? `${m}m ${s}s` : `${s}s`
          const currentStep =
            asString(ongoingStep?.name) ||
            asString(failedStep?.name) ||
            asString(firstPending?.name)

          snapshot.status = status
          snapshot.totalSteps = totalSteps
          snapshot.completedSteps = completedSteps
          snapshot.currentStep = currentStep
          if (totalSteps > 0 && hasValidRuntime) snapshot.totalRuntime = totalRuntime
          else if (totalSteps === 0) snapshot.totalRuntime = undefined
        }
      } catch {
        console.warn('Failed to read flow.json for snapshot')
      }

      try {
        const params = await readWorkspaceParametersResourceApi()
        if (!isCurrent()) return
        if (isRecord(params)) {
          const pdk = asString(params['PDK']) ?? asString(params.pdk)
          const topModule = asString(params['Top module']) ?? asString(params.top_module)
          const frequencyTarget =
            asNumber(params['Frequency max [MHz]']) ?? asNumber(params.frequency_max)
          if (pdk !== undefined) snapshot.pdk = pdk
          if (topModule !== undefined) snapshot.topModule = topModule
          if (frequencyTarget !== undefined) snapshot.frequencyTarget = frequencyTarget
          const dieArea = params['Die Area'] ?? params.die_area
          const core = params.Core ?? params.core
          const coreUtilization =
            (isRecord(dieArea)
              ? (asNumber(dieArea.utilization) ?? asNumber(dieArea.utilitization))
              : undefined) ??
            (isRecord(core)
              ? (asNumber(core.Utilization) ??
                asNumber(core.utilization) ??
                asNumber(core.Utilitization) ??
                asNumber(core.utilitization))
              : undefined)
          if (coreUtilization !== undefined) snapshot.coreUtilization = coreUtilization
        }
      } catch {
        console.warn('Failed to read parameters.json for snapshot')
      }
    }

    const currentIdx = recentProjects.value.findIndex(
      (p) => normalizePath(p.path) === projectPath,
    )
    if (currentIdx === -1) return
    if (!isCurrent()) return

    Object.assign(recentProjects.value[currentIdx], snapshot)
    if (
      Object.prototype.hasOwnProperty.call(snapshot, 'currentStep') &&
      snapshot.currentStep === undefined
    ) {
      delete recentProjects.value[currentIdx].currentStep
    }
    if (
      Object.prototype.hasOwnProperty.call(snapshot, 'totalRuntime') &&
      snapshot.totalRuntime === undefined
    ) {
      delete recentProjects.value[currentIdx].totalRuntime
    }
    if (!isCurrent()) return
    const serialized = recentProjects.value.map(serializeProject)
    if (!isCurrent()) return
    await setSetting('recent_projects', serialized)
    if (!isCurrent()) {
      const latestSerialized = recentProjects.value.map(serializeProject)
      await setSetting('recent_projects', latestSerialized)
    }
  }

  const closeProject = async () => {
    const closeProjectRequestId = ++openProjectRequestSequence
    const isCurrentCloseRequest = () =>
      closeProjectRequestId === openProjectRequestSequence
    const closingWorkspaceHandle =
      workspaceLifecycle.session.value.state === 'active'
        ? workspaceLifecycle.session.value.workspaceId
        : ''
    const closingDesignTool = currentProject.value?.designTool ?? 'backend'
    if (currentProject.value) {
      try {
        await snapshotCurrentProject(isCurrentCloseRequest)
      } catch (err) {
        console.error('Failed to snapshot project data on close:', err)
      }
    }
    if (!isCurrentCloseRequest()) return

    const closingProjectPath = currentProject.value?.path
    currentProject.value = null
    disconnectRuntimeEvents()
    workspaceLifecycle.closeSession()
    runtimeBackendConnecting.value = false

    // Queue both clears before yielding so a later open always writes after them.
    const clearProjectRootPromise = clearProjectRoot()
    const clearCurrentProjectPathPromise = closingProjectPath
      ? clearCurrentProjectPathIfMatches(closingProjectPath)
      : clearCurrentProjectPath()
    const unbindWindowPromise = unbindWorkspaceWindow(closingProjectPath)
    await releaseWorkspaceHandle(closingWorkspaceHandle, closingDesignTool)
    await Promise.all([
      clearProjectRootPromise,
      clearCurrentProjectPathPromise,
      unbindWindowPromise,
    ])
    if (isCurrentCloseRequest()) {
      await updateWindowTitle()
    }
  }

  /**
   * 建立 runtime event 连接，订阅 workspace 的运行生命周期通知
   */
  function connectBackendRuntimeEvents(
    workspaceId: string,
    sessionId: string,
    options?: BackendRuntimeEventClientOptions,
  ): void {
    const projectPath = currentProject.value?.path
    const client = connectBackendRuntimeEventSession(workspaceId, projectPath, {
      allowDirectoryFallback: options?.allowDirectoryFallback,
      isCurrent: () => workspaceLifecycle.isCurrentSession(sessionId),
      onEvent: (event) => {
        backendRuntimeEvents.value.push(event)
        if (backendRuntimeEvents.value.length > 200) {
          backendRuntimeEvents.value.splice(0, backendRuntimeEvents.value.length - 200)
        }
        backendRuntimeEventVersion.value++
        if (
          event.type !== 'runtime.protocol' ||
          event.event.payload.sourceType !== 'step.log'
        ) {
          backendNonLogEventVersion.value++
        }
      },
      onFailure: (failure) => {
        const rawMessage = failure.message
        const [message, ...detailLines] = rawMessage.split('\n')
        const previousRun =
          isRecord(failure.details) && failure.details.previousRun === true
        const stepTitle = failure.step
          ? `${failure.step.charAt(0).toUpperCase()}${failure.step.slice(1)}`
          : ui('Flow')
        notificationStore.addNotification({
          key: failure.operationId,
          severity: 'error',
          title: failure.sidecarStopped
            ? 'ECC sidecar stopped'
            : previousRun
              ? `Previous ${stepTitle} run was interrupted`
              : failure.code === 'interrupted' || failure.terminalState === 'interrupted'
                ? `${stepTitle} interrupted`
                : ui('{0} failed', stepTitle),
          message: message?.trim() || 'ECC runtime operation failed.',
          detail:
            detailLines.join('\n').trim() ||
            (failure.code === 'interrupted' || failure.terminalState === 'interrupted'
              ? 'The step was marked Incomplete and was not rerun automatically.'
              : 'Review the step log before rerunning.'),
          logFile: failure.logFile,
        })
      },
      onInvalidate: (step) => {
        workspaceLifecycle.invalidate(WORKSPACE_RESULT_INVALIDATION_SCOPES, {
          sessionId,
          reason: 'runtime-event',
          step,
        })
      },
      onRevision: (revision) => {
        workspaceLifecycle.updateWorkspaceRevision(revision, sessionId)
      },
      onRerunPrepared: (event) => {
        notifyWorkspaceRerunPrepared(event)
        if (event.scope === 'flow') {
          requestHomeRunArtifactReset(event.projectPath)
        }
      },
      onStepCommit: scheduleStepRefresh,
      onTerminal: (directory) => {
        const resolvedDirectory = directory ?? currentProject.value?.path
        if (resolvedDirectory) clearFlowExecutionActiveForWorkspace(resolvedDirectory)
        // The final step commit precedes the terminal event on the same
        // channel, so the overview read here observes the settled state.
        void snapshotCurrentProject(() =>
          workspaceLifecycle.isCurrentSession(sessionId),
        ).catch((error) =>
          console.warn('Failed to snapshot workspace summary on flow terminal:', error),
        )
      },
    })
    backendRuntimeEventClient.value = client
    unregisterRuntimeEventCleanup = workspaceLifecycle.registerCleanup(
      () => {
        if (backendRuntimeEventClient.value === client) {
          backendRuntimeEventClient.value = null
        }
        client.close()
      },
      { sessionId, label: 'backend runtime event client' },
    )
  }

  function connectRuntimeEvents(
    workspaceId: string,
    designTool: DesignTool = 'backend',
    sessionId = workspaceLifecycle.session.value.sessionId,
    options?: BackendRuntimeEventClientOptions,
  ) {
    // 如果已有连接，先关闭
    disconnectRuntimeEvents()
    handledRuntimeProtocolEvents.clear()

    if (designTool === 'backend') {
      connectBackendRuntimeEvents(workspaceId, sessionId, options)
      return
    }

    const client = runtimeEventApi.createFrontendRuntimeEventClient(workspaceId, {
      workspaceDirectory: currentProject.value?.path,
    })

    // 注册通用处理器，收集所有通知到 runtimeEvents
    client.onAll((response) => {
      if (!workspaceLifecycle.isCurrentSession(sessionId)) return
      if (response.response === 'error' || response.data?.type === 'error') {
        const rawMessage = response.message?.[0] || 'ECC runtime operation failed.'
        const [message, ...detailLines] = rawMessage.split('\n')
        const operationId = asString(response.data?.jobId)
        const step = asString(response.data?.step)
        const interrupted = response.data?.errorCode === 'interrupted'
        const errorDetails = response.data?.errorDetails
        const previousRun =
          typeof errorDetails === 'object' &&
          errorDetails !== null &&
          'previousRun' in errorDetails &&
          errorDetails.previousRun === true
        const stepTitle = step
          ? `${step.charAt(0).toUpperCase()}${step.slice(1)}`
          : ui('Flow')
        notificationStore.addNotification({
          key: operationId,
          severity: 'error',
          title:
            response.data?.method === 'runtime.exited'
              ? 'ECC sidecar stopped'
              : previousRun
                ? `Previous ${stepTitle} run was interrupted`
                : interrupted
                  ? `${stepTitle} interrupted`
                  : ui('{0} failed', stepTitle),
          message: message?.trim() || 'ECC runtime operation failed.',
          detail:
            detailLines.join('\n').trim() ||
            (interrupted
              ? 'The step was marked Incomplete and was not rerun automatically.'
              : 'Review the step log before rerunning.'),
          logFile: asString(response.data?.logFile),
        })
      }
      // 过滤心跳消息，不记录到 messages
      if (response.data?.type !== 'heartbeat') {
        const runtimeEventId = asString(response.data?.runtimeEventId)
        const operationId = asString(response.data?.jobId)
        const eventType = asString(response.data?.runtimeProtocolType)
        const workspaceHandle = asString(response.data?.workspaceId)
        const runtimeInstanceId = asString(response.data?.runtimeInstanceId)
        const step = asString(response.data?.step) ?? ''
        const stepCommitId = asString(response.data?.stepCommitId)
        const workspaceRevision = asNumber(response.data?.workspaceRevision)
        if (workspaceRevision !== undefined) {
          workspaceLifecycle.updateWorkspaceRevision(workspaceRevision, sessionId)
        }
        const runtimeEventKey = runtimeEventId
          ? [
              workspaceHandle ?? '',
              runtimeInstanceId ?? '',
              operationId ?? '',
              runtimeEventId,
            ].join('\u001f')
          : ''
        const duplicate = Boolean(
          runtimeEventKey && handledRuntimeProtocolEvents.has(runtimeEventKey),
        )
        if (runtimeEventKey && !duplicate) {
          handledRuntimeProtocolEvents.add(runtimeEventKey)
          if (handledRuntimeProtocolEvents.size > 512) {
            handledRuntimeProtocolEvents.delete(
              handledRuntimeProtocolEvents.values().next().value!,
            )
          }
        }
        if (duplicate) return
        runtimeEvents.value.push(response)
        if (runtimeEvents.value.length > 200) {
          runtimeEvents.value.splice(0, runtimeEvents.value.length - 200)
        }
        runtimeEventVersion.value++
        const rerunPrepared = frontendWorkspaceRerunPreparedEvent(response)
        if (rerunPrepared) {
          notifyWorkspaceRerunPrepared(rerunPrepared)
        }
        if (rerunPrepared?.scope === 'flow') {
          const resetProjectPath = rerunPrepared.projectPath
          if (resetProjectPath) {
            requestHomeRunArtifactReset(resetProjectPath)
          }
        }
        invalidateResourcesForFrontendRuntimeEvent(response, sessionId)
        if (
          eventType === 'step.completed' &&
          runtimeEventId &&
          operationId &&
          workspaceHandle
        ) {
          scheduleStepRefresh({
            eventId: runtimeEventId,
            operationId,
            step,
            stepCommitId,
            workspaceRevision,
            workspaceHandle,
          })
        }
        if (isTerminalFrontendRuntimeOperationEvent(response)) {
          const directory =
            asString(response.data?.directory) ?? currentProject.value?.path
          if (directory) clearFlowExecutionActiveForWorkspace(directory)
        }
      }
    })

    client.connect()
    runtimeEventClient.value = client
    unregisterRuntimeEventCleanup = workspaceLifecycle.registerCleanup(
      () => {
        if (runtimeEventClient.value === client) {
          runtimeEventClient.value = null
        }
        client.close()
      },
      {
        sessionId,
        label: 'runtime event client',
      },
    )
    console.log(`Runtime events connected for workspace: ${workspaceId}`)
  }

  /**
   * 断开 runtime event 连接
   */
  function disconnectRuntimeEvents() {
    unregisterRuntimeEventCleanup?.()
    unregisterRuntimeEventCleanup = null
    if (runtimeEventClient.value) {
      runtimeEventClient.value.close()
      runtimeEventClient.value = null
    }
    if (backendRuntimeEventClient.value) {
      backendRuntimeEventClient.value.close()
      backendRuntimeEventClient.value = null
    }
    runtimeEvents.value = []
    backendRuntimeEvents.value = []
    // The optimistic run cursor points into the event buffer above; without
    // the buffer it must not resurrect a running step after a reconnect
    // (for example after an in-place workspace update).
    clearBackendOptimisticRun()
    handledRefreshRuntimeEvents.clear()
    handledRuntimeProtocolEvents.clear()
  }

  function frontendRuntimeEventInvalidationScopes(
    response: FrontendRuntimeEventResponse,
  ): WorkspaceInvalidationScope[] | null {
    const event = response.data
    const eventType = event?.type as string | undefined
    const protocolType = asString(event?.runtimeProtocolType)
    const eventDesignTool = asString(event?.designTool)
    // GUI flow steps already update their visible state and log from the runtime
    // event. Reading Home, snapshots, reports, and maps here would start several
    // independent NFS scans before the renderer can acknowledge the step.
    if (protocolType === 'step.started' || protocolType === 'step.log') return null
    if (protocolType === 'step.completed') return null
    if (protocolType === 'operation.rerun_prepared') return ['all']
    if (
      !eventType ||
      !['step_complete', 'task_complete', 'error', 'cancelled'].includes(eventType)
    ) {
      return null
    }

    const cmd = event.cmd as string | undefined
    if (cmd && !['run_step', 'rtl2gds'].includes(cmd)) {
      return null
    }

    // A frontend full-flow step is already reflected by the live runtime
    // event. Its flow.json write can lag behind that event, so reloading the
    // resource here would immediately roll the visible step back. The final
    // task_complete event still performs the broad authoritative refresh.
    if (
      (eventDesignTool === 'frontend' ||
        currentProject.value?.designTool === 'frontend') &&
      cmd === 'rtl2gds' &&
      eventType === 'step_complete'
    ) {
      return null
    }

    // Legacy ECC-FE progress can be emitted after the wrapper operation has
    // already completed, so it has no jobId/runtimeEventId. Do not create a
    // cross-run dedupe key from only the step name: the next rerun must refresh
    // the same step again.
    const refreshIdentity = asString(event.runtimeEventId) ?? asString(event.jobId)
    const refreshKey = refreshIdentity
      ? [refreshIdentity, eventType, event.step, cmd]
          .filter((part): part is string => typeof part === 'string' && part.length > 0)
          .join('|')
      : ''

    if (refreshKey && handledRefreshRuntimeEvents.has(refreshKey)) {
      return null
    }

    // A direct step run can update all workspace resources. Backend full-flow
    // steps retain their incremental resource refresh; frontend full-flow
    // steps returned above and reconcile once the task reaches its terminal event.
    const isIntermediateFullFlowStep = cmd === 'rtl2gds' && eventType === 'step_complete'
    const scopes = new Set<WorkspaceInvalidationScope>(
      isIntermediateFullFlowStep ? ['flow', 'step', 'maps', 'logs'] : ['all'],
    )

    const info = event.info
    if (info && typeof info === 'object') {
      const payload = info as Record<string, unknown>
      if (typeof payload.log_file === 'string') scopes.add('logs')
      if (
        typeof payload.subflow_path === 'string' ||
        typeof payload.step_path === 'string'
      ) {
        scopes.add('step')
        scopes.add('maps')
      }
    }

    if (typeof event.log_file === 'string') scopes.add('logs')
    if (typeof event.subflow_path === 'string' || typeof event.step_path === 'string') {
      scopes.add('step')
      scopes.add('maps')
    }

    if (refreshKey) {
      handledRefreshRuntimeEvents.add(refreshKey)
    }

    return [...scopes]
  }

  function frontendWorkspaceRerunPreparedEvent(
    response: FrontendRuntimeEventResponse,
  ): import('./homeRunArtifacts').WorkspaceRerunPrepared | null {
    const event = response.data
    if (
      event.runtimeProtocolType !== 'operation.rerun_prepared' ||
      event.rerun !== true ||
      (event.rerunScope !== 'flow' && event.rerunScope !== 'step')
    ) {
      return null
    }
    const projectPath =
      asString(event.directory) ??
      currentProject.value?.path ??
      asString(event.workspaceId) ??
      ''
    if (!projectPath) return null
    return {
      affectedSteps: Array.isArray(event.affectedSteps)
        ? event.affectedSteps.filter((step): step is string => typeof step === 'string')
        : [],
      projectPath,
      scope: event.rerunScope,
      targetStep: asString(event.targetStep) ?? '',
    }
  }

  function isTerminalFrontendRuntimeOperationEvent(
    response: FrontendRuntimeEventResponse,
  ): boolean {
    const protocolType = asString(response.data?.runtimeProtocolType)
    if (
      protocolType === 'operation.completed' ||
      protocolType === 'operation.failed' ||
      protocolType === 'operation.cancelled'
    ) {
      return true
    }
    return ['task_complete', 'error', 'cancelled'].includes(String(response.data?.type))
  }

  function invalidateResourcesForFrontendRuntimeEvent(
    response: FrontendRuntimeEventResponse,
    sessionId: string,
  ): void {
    const scopes = frontendRuntimeEventInvalidationScopes(response)
    if (!scopes) return
    workspaceLifecycle.invalidate(scopes, {
      sessionId,
      reason: 'runtime-event',
      step: response.data?.step,
    })
  }

  function invalidateWorkspaceResources(
    scopes: WorkspaceInvalidationScope | WorkspaceInvalidationScope[],
    options: { sessionId?: string } = {},
  ): void {
    workspaceLifecycle.invalidate(scopes, {
      sessionId: options.sessionId ?? workspaceLifecycle.currentSessionId.value,
      reason: 'workspace-composable',
    })
  }

  function waitForRuntimeOperation(
    operationId: string,
    options: { workspaceHandle?: string } = {},
  ): Promise<void> {
    const isTerminalEvent = (event: DesignRuntimeEvent): boolean => {
      return (
        backendRuntimeEventOperationId(event) === operationId &&
        backendRuntimeEventTerminalState(event) !== null
      )
    }
    const finishFromEvent = (
      event: DesignRuntimeEvent,
      resolve: () => void,
      reject: (reason: Error) => void,
    ): void => {
      const terminalState = backendRuntimeEventTerminalState(event)
      if (terminalState === 'succeeded') {
        resolve()
        return
      }
      reject(
        new Error(
          backendRuntimeEventMessage(event) ||
            `ECC operation ${terminalState ?? 'failed'}.`,
        ),
      )
    }

    const completed = [...backendRuntimeEvents.value].reverse().find(isTerminalEvent)
    if (completed) {
      return new Promise((resolve, reject) => finishFromEvent(completed, resolve, reject))
    }

    const client = options.workspaceHandle ? null : backendRuntimeEventClient.value
    const workspaceHandle =
      options.workspaceHandle ?? workspaceLifecycle.session.value.workspaceId
    const waitForOperation = getDesktopApi().ecc.runtime?.waitForOperation
    if (!client && (!waitForOperation || !workspaceHandle)) {
      return Promise.reject(new Error('ECC runtime operation stream is unavailable.'))
    }

    if (options.workspaceHandle && waitForOperation) {
      return waitForOperation({ operationId, workspaceHandle }).then((operation) => {
        if (operation.state === 'succeeded') return
        throw new Error(operation.error?.message ?? `ECC operation ${operation.state}.`)
      })
    }

    return new Promise<void>((resolve, reject) => {
      let unregisterCleanup: (() => void) | null = null
      let settled = false
      const settle = (complete: () => void) => {
        if (settled) return
        settled = true
        cleanup()
        complete()
      }
      const handler = (event: DesignRuntimeEvent) => {
        if (!isTerminalEvent(event)) return
        finishFromEvent(
          event,
          () => settle(resolve),
          (reason) => settle(() => reject(reason)),
        )
      }
      const cleanup = () => {
        client?.offAll(handler)
        unregisterCleanup?.()
        unregisterCleanup = null
      }
      client?.onAll(handler)
      unregisterCleanup = workspaceLifecycle.registerCleanup(
        () => {
          settle(() =>
            reject(new Error('Workspace closed before the ECC operation completed.')),
          )
        },
        { label: `runtime operation ${operationId}` },
      )

      const terminal = [...backendRuntimeEvents.value].reverse().find(isTerminalEvent)
      if (terminal) {
        finishFromEvent(
          terminal,
          () => settle(resolve),
          (reason) => settle(() => reject(reason)),
        )
        return
      }

      if (waitForOperation && workspaceHandle) {
        void waitForOperation({ operationId, workspaceHandle }).then(
          (operation) => {
            if (operation.state === 'succeeded') {
              settle(resolve)
              return
            }
            settle(() =>
              reject(
                new Error(
                  operation.error?.message ?? `ECC operation ${operation.state}.`,
                ),
              ),
            )
          },
          (reason: unknown) =>
            settle(() =>
              reject(
                reason instanceof Error
                  ? reason
                  : new Error('ECC operation wait failed.'),
              ),
            ),
        )
      }
    })
  }

  return {
    loadRecentProjects,
    removeRecentProject,
    currentProject,
    recentProjects,
    openProject,
    newProject,
    importProject,
    closeProject,
    snapshotCurrentProject,
    restoreActiveWorkspaceFileScope,
    runtimeEvents,
    runtimeEventVersion,
    backendRuntimeEvents,
    backendRuntimeEventVersion,
    backendNonLogEventVersion,
    resourceVersions: workspaceLifecycle.resourceVersions,
    workspaceSession: workspaceLifecycle.session,
    invalidateWorkspaceResources,
    waitForRuntimeOperation,
    // 准备工作区时的全屏遮罩（见 App.vue）
    runtimeBackendConnecting,
    runtimeBackendTitle,
    runtimeBackendSubtitle,
    ensureApiReady,
    lastWorkspaceCreationError,
    // Toast
    showToast,
  }
}
