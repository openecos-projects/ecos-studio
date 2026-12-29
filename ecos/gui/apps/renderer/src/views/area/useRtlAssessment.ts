import { ui } from '@/i18n/messages'
import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { joinLocalPath, normalizeLocalPath, summarizePpa } from '@ecos-studio/shared'
import type {
  AreaEstimateResult,
  AreaOptions,
  AreaRtlFile,
  ProjectManifest,
  TimingEstimateResult,
  TimingWhatIfRequest,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkspace } from '@/composables/useWorkspace'
import { getWorkspaceRuntimeSnapshotApi } from '@/api/workspaceResources'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import { useNotificationStore } from '@/stores/notificationStore'
import {
  discoverProjectForWorkspace,
  readProjectManagementManifest,
} from '@/utils/projectManagementRead'
import { requestWorkspaceWizard } from '@/utils/workspaceNavigation'
import type { TimingProfile } from '@ecos/ai-core'
import { readProjectDesignDefaults } from '@/components/project-hub/workspaceParamsToml'
import { recentPpa, recordPpa } from './quickPpa'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim()
  }
  return ''
}

// Older ECC versions can time out before publishing a complete measurement.
// Show only the observed numbers. There is no snapshot for projections or writes.
function synthesisFacts(error: unknown) {
  if (!isRecord(error) || error.code !== 'ECC_TIMING_ESTIMATE_TIMEOUT') return []
  const details = error.details
  if (!isRecord(details) || details.stage !== 'post_synth_sta') return []
  const facts: string[] = []
  const { yosysAreaUm2, cellCount, macroCount } = details
  if (
    typeof yosysAreaUm2 === 'number' &&
    Number.isFinite(yosysAreaUm2) &&
    yosysAreaUm2 >= 0
  )
    facts.push(ui('Yosys 面积') + ' ' + yosysAreaUm2 + ' µm²')
  if (typeof cellCount === 'number' && Number.isSafeInteger(cellCount) && cellCount >= 0)
    facts.push(ui('单元') + ' ' + cellCount)
  if (
    typeof macroCount === 'number' &&
    Number.isSafeInteger(macroCount) &&
    macroCount >= 0
  )
    facts.push(ui('宏单元') + ' ' + macroCount)
  return facts
}

function firstPositiveNumber(...values: unknown[]): number | '' {
  for (const value of values) {
    const parsed = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(parsed) && parsed > 0) return parsed
  }
  return ''
}

export function useRtlAssessment() {
  const modes = computed(() => ({
    combined: ui('面积 + 时序联合（推荐）'),
    area: ui('极速面积预估'),
    timing: ui('纯时序评估 (Post-Synth STA)'),
  }))
  const mode = ref<keyof typeof modes.value>('combined')
  const profile = ref<TimingProfile>('fast-timing-v1')
  const congestion = ref<'low' | 'typical' | 'high'>('typical')
  const topPaths = ref(10)
  const sdc = ref('')
  const directory = ref('')
  const timing = shallowRef<TimingEstimateResult>()
  const selectedScenario = ref<'compact' | 'recommended' | 'headroom'>('recommended')
  const overrideUtilizations = ref<NonNullable<AreaOptions['overrideUtilizations']>>({})
  const util = computed({
    get() {
      const key = selectedScenario.value
      return Math.round(
        100 *
          (overrideUtilizations.value[key] ??
            estimate.value?.physicalEstimate.scenarios?.[key].targetUtilization ??
            0),
      )
    },
    set(percent: number) {
      overrideUtilizations.value[selectedScenario.value] = percent / 100
      void project()
    },
  })
  function timingApi() {
    const bridge = getDesktopApi().timingEstimate
    if (!bridge) throw Error(ui('请更新 ECOS Studio 以启用时序评估。'))
    return bridge
  }
  function setTiming(result: TimingEstimateResult) {
    timing.value = result
    const { snapshotId, physicalEstimate, fit, measurement } = result
    estimate.value =
      physicalEstimate && measurement.areaMeasurement
        ? {
            snapshotId,
            measurement: measurement.areaMeasurement,
            physicalEstimate,
            fit,
          }
        : undefined
  }

  const route = useRoute()
  const router = useRouter()
  const notifications = useNotificationStore()
  const { currentProject, workspaceSession, openProject, invalidateWorkspaceResources } =
    useWorkspace()
  const activeWorkspace = computed(() =>
    currentProject.value?.designTool === 'frontend'
      ? undefined
      : currentProject.value?.path,
  )
  function queryString(key: string) {
    const value = route.query[key]
    return typeof value === 'string' && value ? value : undefined
  }
  const projectEntry = computed(() => {
    const projectRoot = queryString('projectRoot')
    if (route.query.from !== 'projects' || !projectRoot) return
    return {
      projectRoot,
      projectName:
        queryString('projectName') ?? projectRoot.split(/[/\\]/).filter(Boolean).pop(),
      workspacePath: queryString('workspacePath') ?? projectRoot,
      workspaceId: queryString('workspaceId'),
    }
  })
  const projectManifest = shallowRef<ProjectManifest | null>(null)
  const discoveredProjectRoot = ref<string>()
  const resolvedProjectRoot = computed(
    () => projectEntry.value?.projectRoot ?? discoveredProjectRoot.value,
  )
  const workspace = computed(
    () => projectEntry.value?.workspacePath ?? activeWorkspace.value,
  )
  const projectName = computed(
    () =>
      projectEntry.value?.projectName ??
      projectManifest.value?.name ??
      currentProject.value?.name,
  )
  const isActiveTarget = computed(() =>
    Boolean(
      workspace.value &&
      activeWorkspace.value &&
      normalizeLocalPath(workspace.value) === normalizeLocalPath(activeWorkspace.value),
    ),
  )
  const activeTargetHandle = computed(() => {
    const session = workspaceSession.value
    return isActiveTarget.value && session.state === 'active'
      ? session.workspaceId
      : undefined
  })
  const targetWorkspace = computed(() => {
    const entry = projectEntry.value
    if (entry?.workspaceId && entry.workspacePath !== entry.projectRoot) {
      return { id: entry.workspaceId, path: entry.workspacePath }
    }
    const manifest = projectManifest.value
    if (!manifest?.workspaces?.length) return null
    const baselineId = manifest.qor_baseline?.workspace_id
    const picked =
      manifest.workspaces.find(
        (ws) => ws.workspace_id === baselineId && ws.status !== 'archived',
      ) ?? manifest.workspaces.find((ws) => ws.status !== 'archived')
    if (!picked) return null
    return {
      id: picked.workspace_id,
      path: picked.workspace_path.startsWith('/')
        ? picked.workspace_path
        : joinLocalPath(manifest.root_path, picked.workspace_path),
    }
  })
  const useProject = ref(!!workspace.value)
  watch(
    () => projectEntry.value?.workspacePath,
    (path) => {
      if (path) useProject.value = true
    },
  )
  const ppaRuns = computed(() => {
    if (!useProject.value) return undefined
    const ws = workspace.value
    const root = resolvedProjectRoot.value
    return (
      (ws ? recentPpa.get(ws) : undefined) ?? (root ? recentPpa.get(root) : undefined)
    )
  })
  const rtl = ref(''),
    files = ref<AreaRtlFile[]>([]),
    top = ref(''),
    clock = ref(''),
    noClock = ref(false)
  const targetCoreUtil = ref<number | ''>('')
  const target = ref<AreaOptions['targetProfile']>('mpc-frame')
  const freq = ref<number | ''>(''),
    pins = ref<number | ''>(''),
    aspect = ref(1)
  const macro = ref(false),
    width = ref(600),
    height = ref(400),
    count = ref(1)
  const estimate = shallowRef<AreaEstimateResult>()
  const busy = ref(false),
    updating = ref(false),
    loading = ref(false),
    saving = ref(false)
  const partialSynthesis = ref<string[]>([])
  const error = ref(''),
    revision = ref<number>()
  const hasFloorplan = ref(false)
  const projectSavedCoreUtil = ref<number | null>(null)
  const canApplyToActiveWorkspace = computed(() =>
    Boolean(activeTargetHandle.value && hasFloorplan.value && revision.value != null),
  )
  const canApplyToProjectDefaults = computed(() =>
    Boolean(
      useProject.value &&
      resolvedProjectRoot.value &&
      typeof getDesktopApi().areaEstimate?.applyProjectCoreUtil === 'function',
    ),
  )
  const saveError = ref('')
  const locked = computed(() => busy.value || loading.value || saving.value)
  let sequence = 0
  let applyingWorkspace = false
  let autoRun = route.query.run === '1'
  function api() {
    const bridge = getDesktopApi().areaEstimate
    if (!bridge) throw Error(ui('请更新 ECOS Studio 以启用面积预估。'))
    return bridge
  }
  function message(e: unknown) {
    return isRecord(e) && typeof e.message === 'string' ? e.message : String(e)
  }
  function selectMode(next: keyof typeof modes.value) {
    if (mode.value === next || locked.value) return
    mode.value = next
    reset()
  }
  function reset() {
    sequence++
    estimate.value = undefined
    timing.value = undefined
    partialSynthesis.value = []
    selectedScenario.value = 'recommended'
    updating.value = false
    saveError.value = ''
    projectSavedCoreUtil.value = null
    error.value = ''
    macro.value = false
  }
  async function cancel() {
    try {
      await (mode.value === 'area' ? api() : timingApi()).cancel()
    } catch (e) {
      error.value = message(e)
    }
  }
  onUnmounted(() => {
    sequence++
    if (busy.value) void cancel()
  })
  watch(
    [
      workspace,
      () => projectEntry.value?.projectRoot,
      activeTargetHandle,
      () => (activeTargetHandle.value ? workspaceSession.value.sessionId : undefined),
      useProject,
    ],
    async () => {
      if (applyingWorkspace) return
      if (busy.value) void cancel()
      busy.value = false
      reset()
      sdc.value = top.value = clock.value = freq.value = ''
      noClock.value = false
      revision.value = undefined
      hasFloorplan.value = false
      projectManifest.value = null
      discoveredProjectRoot.value = undefined
      loading.value = false
      if (!workspace.value) useProject.value = false
      if (!useProject.value) return
      const token = sequence
      const handle = activeTargetHandle.value
      const entryRoot = projectEntry.value?.projectRoot
      if (handle) {
        loading.value = true
        try {
          const session = workspaceSession.value
          const data = await getWorkspaceRuntimeSnapshotApi(handle)
          if (token !== sequence) return
          if (data.directory !== workspace.value)
            throw Error(ui('工作区已切换，请重试。'))
          revision.value =
            data.engineeringSnapshot?.workspaceRevision ?? session.workspaceRevision
          hasFloorplan.value = data.flow.steps.some(
            (step) => step.name === 'pre_floorplan' || step.name === 'floorplan',
          )
          const p = data.parameters
          top.value = String(p['Top module'] ?? p.top_module ?? '')
          clock.value = String(p.Clock ?? p.clock ?? '')
          freq.value = firstPositiveNumber(
            p['Frequency max [MHz]'],
            p.frequency_max,
            p['design.frequency_mhz'],
            p.frequency_mhz,
          )
          if (!entryRoot && getDesktopApi().projectManagement?.discoverProject) {
            const manifest = await discoverProjectForWorkspace(data.directory).catch(
              () => null,
            )
            if (token === sequence && manifest) {
              projectManifest.value = manifest
              discoveredProjectRoot.value = manifest.root_path
            }
          }
        } catch (e) {
          if (token === sequence) error.value = message(e)
          return
        } finally {
          if (token === sequence) loading.value = false
        }
      } else if (entryRoot && getDesktopApi().projectManagement?.readManifest) {
        loading.value = true
        try {
          const manifest = await readProjectManagementManifest(entryRoot).catch(
            () => null,
          )
          if (token !== sequence) return
          projectManifest.value = manifest
          if (manifest) {
            const params = isRecord(manifest.base_design.parameters)
              ? manifest.base_design.parameters
              : {}
            top.value = firstString(
              params.top_module,
              params.Top,
              params['Top Module'],
              manifest.base_design.top_module,
            )
            clock.value = firstString(
              params.clock,
              params.Clock,
              manifest.base_design.clock,
            )
            freq.value = firstPositiveNumber(
              params.frequency_max,
              params.frequency_mhz,
              params['Frequency max [MHz]'],
              params['design.frequency_mhz'],
            )
          }
        } finally {
          if (token === sequence) loading.value = false
        }
      }
      if (token !== sequence) return
      const root = resolvedProjectRoot.value
      if (root && (!handle || !freq.value)) {
        loading.value = true
        const defaults = await readProjectDesignDefaults(root)
        if (token !== sequence) return
        freq.value = firstPositiveNumber(defaults.frequency, freq.value)
        top.value ||= firstString(defaults.top)
        loading.value = false
      }
      if (autoRun) {
        autoRun = false
        void submit()
      }
    },
    { immediate: true },
  )

  async function pickDirectory() {
    const token = sequence
    loading.value = true
    try {
      const path = await api().pickDirectory()
      if (path && sequence === token) {
        const defaults = await readProjectDesignDefaults(path)
        if (sequence !== token) return
        loading.value = false
        clearFiles()
        directory.value = path
        freq.value = firstPositiveNumber(defaults.frequency, freq.value)
        top.value = firstString(defaults.top, top.value)
      }
    } catch (e) {
      if (token === sequence) error.value = message(e)
    } finally {
      if (token === sequence) loading.value = false
    }
  }
  function clearFiles() {
    directory.value = ''
    files.value = []
    rtl.value = ''
    reset()
  }
  async function pickFiles() {
    const token = sequence
    loading.value = true
    try {
      const picked = await api().pickFiles()
      if (!picked.length || sequence !== token) return
      loading.value = false
      directory.value = ''
      files.value = picked
      rtl.value = picked[0].content
      reset()
    } catch (e) {
      if (token === sequence) error.value = message(e)
    } finally {
      if (token === sequence) loading.value = false
    }
  }
  function options(): AreaOptions {
    return {
      targetProfile: target.value,
      ...(target.value === 'free' &&
        targetCoreUtil.value !== '' && { targetCoreUtil: targetCoreUtil.value / 100 }),
      aspectRatio: aspect.value,
      overrideUtilizations: { ...overrideUtilizations.value },
      targetFrequencyMhz: freq.value === '' ? undefined : freq.value,
      signalIoCount: pins.value === '' ? undefined : pins.value,
    }
  }
  async function submit() {
    if (locked.value) return
    reset()
    const token = sequence
    const workspacePath = useProject.value ? workspace.value : undefined
    const projectRoot = useProject.value ? resolvedProjectRoot.value : undefined
    const workspaceRevision = revision.value
    try {
      busy.value = true
      const runTarget = isActiveTarget.value
        ? workspacePath
        : (projectRoot ?? workspacePath)
      const source = runTarget
        ? { workspacePath: runTarget }
        : directory.value
          ? { workspacePath: directory.value }
          : {
              files: [
                { path: files.value[0]?.path ?? 'design.sv', content: rtl.value },
                ...files.value.slice(1).map((f) => ({ ...f })),
              ],
            }
      const request = {
        ...source,
        ...options(),
        topModule: top.value || undefined,
        clockPort: noClock.value ? undefined : clock.value || undefined,
        noClock: noClock.value,
      }
      if (mode.value === 'area') {
        const result = await api().run(request)
        if (token !== sequence) return
        freq.value = result.measurement.clocks.assumedFrequencyMhz
        estimate.value = result
      } else {
        const result = await timingApi().run({
          ...request,
          mode: mode.value,
          profile: profile.value,
          topPaths: topPaths.value,
          sdcContent: sdc.value.trim() || undefined,
          congestionAssumption: congestion.value,
        })
        if (token !== sequence) return
        freq.value =
          result.timingAnalysis.measuredPostSynth?.targetFrequencyMhz ??
          result.measurement.areaMeasurement?.clocks.assumedFrequencyMhz ??
          freq.value
        setTiming(result)
        if (workspacePath || projectRoot) {
          const runRecord = {
            estimate: summarizePpa(result),
            workspace: workspacePath ?? projectRoot!,
            revision: workspaceRevision,
            targetProfile: request.targetProfile,
          }
          if (workspacePath) recordPpa(workspacePath, runRecord)
          if (projectRoot && projectRoot !== workspacePath) {
            recordPpa(projectRoot, runRecord)
          }
        }
      }
    } catch (e) {
      if (token !== sequence) return
      if (mode.value === 'combined') partialSynthesis.value = synthesisFacts(e)
      if (!partialSynthesis.value.length)
        error.value = message(e).includes('不支持 timing-estimate')
          ? ui(
              '当前 ECC 不支持 timing-estimate。请更新 ECC 或通过 ECC_TIMING_ESTIMATE_BIN 指定支持时序评估的程序。',
            )
          : message(e)
    } finally {
      if (token === sequence) busy.value = loading.value = false
    }
  }
  async function project() {
    const snapshotId = timing.value?.snapshotId ?? estimate.value?.snapshotId
    if (!snapshotId || locked.value) return
    const token = ++sequence
    updating.value = true
    saveError.value = ''
    projectSavedCoreUtil.value = null
    error.value = ''
    try {
      const changes: TimingWhatIfRequest = {
        ...options(),
        snapshotId,
        hypotheticalMacros: macro.value
          ? [
              {
                name: 'RAM',
                widthUm: width.value,
                heightUm: height.value,
                count: count.value,
              },
            ]
          : [],
      }
      if (timing.value) {
        const result = await timingApi().whatIf({
          ...changes,
          congestionAssumption: congestion.value,
        })
        if (token === sequence) setTiming(result)
      } else {
        const result = await api().whatIf(changes)
        if (token === sequence) estimate.value = result
      }
    } catch (e) {
      if (token === sequence) error.value = message(e)
    } finally {
      if (token === sequence) updating.value = false
    }
  }
  function selectedRecommendedCoreUtil(): number | null {
    const result = estimate.value?.physicalEstimate
    const recommended = result?.scenarios?.[selectedScenario.value].recommendedCoreUtil
    if (
      !recommended ||
      !useProject.value ||
      result?.requiresResynthesisForVerification ||
      timing.value?.timingAnalysis.requiresResynthesisForVerification ||
      !!error.value ||
      updating.value ||
      locked.value
    )
      return null
    return Number(recommended.toFixed(4))
  }
  async function apply() {
    const coreUtil = selectedRecommendedCoreUtil()
    const handle = activeTargetHandle.value
    if (
      !coreUtil ||
      !canApplyToActiveWorkspace.value ||
      !handle ||
      revision.value == null
    )
      return
    const token = sequence
    saving.value = true
    saveError.value = ''
    try {
      const saved = await updateWorkspaceConfigurationApi({
        commandId: crypto.randomUUID(),
        workspaceHandle: handle,
        expectedWorkspaceRevision: revision.value,
        configuration: {
          design: {},
          pdk: {},
          parameters: { 'floorplan.core_util': coreUtil },
        },
      })
      if (token !== sequence) return
      if (!('workspaceRevision' in saved) || typeof saved.workspaceRevision !== 'number')
        throw Error(ui('未收到工作区更新版本，请刷新后重试。'))
      workspaceSession.value.workspaceRevision = revision.value = saved.workspaceRevision
      invalidateWorkspaceResources('all')
      notifications.addNotification({
        title: ui('已更新工作区配置'),
        message: ui(
          '已将 floorplan.core_util 更新为 {0}，已返回工作区（未自动启动流程）。',
          coreUtil,
        ),
        severity: 'info',
      })
      await router.push('/workspace/home')
    } catch (e) {
      if (token === sequence) saveError.value = message(e)
    } finally {
      saving.value = false
    }
  }
  async function applyToProject() {
    const coreUtil = selectedRecommendedCoreUtil()
    const projectRoot = resolvedProjectRoot.value
    const applyProject = getDesktopApi().areaEstimate?.applyProjectCoreUtil
    if (!coreUtil || !projectRoot || !applyProject) return
    const token = sequence
    saving.value = true
    saveError.value = ''
    try {
      const saved = await applyProject({ projectRoot, coreUtil })
      if (token !== sequence) return
      projectSavedCoreUtil.value = saved.coreUtil
      notifications.addNotification({
        title: ui('已更新项目默认配置'),
        message: ui(
          '已将项目默认 floorplan.core_util 更新为 {0}，后续新建工作区将自动继承。',
          saved.coreUtil,
        ),
        severity: 'info',
      })
    } catch (e) {
      if (token === sequence) saveError.value = message(e)
    } finally {
      saving.value = false
    }
  }
  async function applyToWorkspace() {
    const coreUtil = selectedRecommendedCoreUtil()
    const targetWs = targetWorkspace.value
    const entry = projectEntry.value
    if (
      applyingWorkspace ||
      !coreUtil ||
      !targetWs ||
      !entry ||
      typeof openProject !== 'function'
    )
      return
    applyingWorkspace = true
    const token = sequence
    saving.value = true
    saveError.value = ''
    try {
      const opened = await openProject(
        {
          id: targetWs.path,
          path: targetWs.path,
          name: `${projectName.value || targetWs.id} · ${targetWs.id}`,
          lastOpened: new Date(),
        },
        {
          projectContext: {
            projectRoot: entry.projectRoot,
            projectName: projectName.value ?? '',
          },
        },
      )
      if (!opened) throw Error(ui('未能打开目标工作区，请重试。'))
      if (token !== sequence) return
      const session = workspaceSession.value
      const handle = session.state === 'active' ? session.workspaceId : undefined
      if (!handle) throw Error(ui('工作区会话未就绪，请打开工作区后重试。'))
      const snapshot = await getWorkspaceRuntimeSnapshotApi(handle)
      if (token !== sequence || workspaceSession.value.sessionId !== session.sessionId)
        return
      const targetHasFloorplan = snapshot.flow.steps.some(
        (step) => step.name === 'pre_floorplan' || step.name === 'floorplan',
      )
      const targetRevision =
        snapshot.engineeringSnapshot?.workspaceRevision ?? session.workspaceRevision
      if (!targetHasFloorplan) {
        throw Error(ui('目标工作区流程不包含 Floorplan 步骤，无法写入 core_util。'))
      }
      if (targetRevision == null) {
        throw Error(ui('未获取到目标工作区版本信息，请重试。'))
      }
      const saved = await updateWorkspaceConfigurationApi({
        commandId: crypto.randomUUID(),
        workspaceHandle: handle,
        expectedWorkspaceRevision: targetRevision,
        configuration: {
          design: {},
          pdk: {},
          parameters: { 'floorplan.core_util': coreUtil },
        },
      })
      if (token !== sequence || workspaceSession.value.sessionId !== session.sessionId)
        return
      if (!('workspaceRevision' in saved) || typeof saved.workspaceRevision !== 'number')
        throw Error(ui('未收到工作区更新版本，请刷新后重试。'))
      workspaceSession.value.workspaceRevision = saved.workspaceRevision
      invalidateWorkspaceResources('all')
      notifications.addNotification({
        title: ui('已更新工作区配置'),
        message: ui(
          '已将 {0} 的 floorplan.core_util 更新为 {1}，已进入工作区（未自动启动流程）。',
          targetWs.id,
          coreUtil,
        ),
        severity: 'info',
      })
      await router.push('/workspace/home')
    } catch (e) {
      if (token === sequence) saveError.value = message(e)
    } finally {
      applyingWorkspace = false
      saving.value = false
    }
  }
  function createWorkspaceWithRecommendation() {
    const coreUtil = selectedRecommendedCoreUtil()
    const entry = projectEntry.value
    if (!coreUtil || !entry) return
    requestWorkspaceWizard({
      initialConfig: {
        designTool: 'backend',
        managedWorkspaceRoot: entry.projectRoot,
        parameters: {
          design: projectManifest.value?.design_name || entry.projectName || '',
          utilization: coreUtil,
          ...(top.value ? { top_module: top.value } : {}),
          ...(!noClock.value && clock.value ? { clock: clock.value } : {}),
          ...(!noClock.value && typeof freq.value === 'number' && freq.value > 0
            ? { frequency_max: freq.value }
            : {}),
        },
        project_context: {
          mode: 'select',
          project_name: entry.projectName || '',
          project_root: entry.projectRoot,
          project_json_path: joinLocalPath(entry.projectRoot, 'project.json'),
          project_id: projectManifest.value?.project_id,
        },
      },
    })
  }

  watch(selectedScenario, () => {
    saveError.value = ''
    projectSavedCoreUtil.value = null
  })
  return {
    modes,
    mode,
    selectMode,
    profile,
    congestion,
    topPaths,
    sdc,
    directory,
    timing,
    selectedScenario,
    util,
    activeWorkspace,
    projectEntry,
    resolvedProjectRoot,
    targetWorkspace,
    projectName,
    workspace,
    isActiveTarget,
    canApplyToActiveWorkspace,
    canApplyToProjectDefaults,
    projectSavedCoreUtil,
    useProject,
    ppaRuns,
    rtl,
    files,
    top,
    clock,
    noClock,
    target,
    targetCoreUtil,
    freq,
    pins,
    aspect,
    macro,
    width,
    height,
    count,
    estimate,
    busy,
    loading,
    updating,
    saving,
    error,
    partialSynthesis,
    revision,
    hasFloorplan,
    saveError,
    locked,
    reset,
    cancel,
    pickDirectory,
    clearFiles,
    pickFiles,
    submit,
    project,
    apply,
    applyToProject,
    applyToWorkspace,
    createWorkspaceWithRecommendation,
  }
}
