import { computed, onUnmounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { normalizeLocalPath, summarizePpa } from '@ecos-studio/shared'
import type {
  AreaEstimateResult,
  AreaOptions,
  AreaRtlFile,
  TimingEstimateResult,
  TimingWhatIfRequest,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkspace } from '@/composables/useWorkspace'
import { getWorkspaceRuntimeSnapshotApi } from '@/api/workspaceResources'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import { useNotificationStore } from '@/stores/notificationStore'
import type { TimingProfile } from '@ecos/ai-core'
import { recentPpa, recordPpa } from './quickPpa'

export function useRtlAssessment() {
  const modes = {
    combined: '面积 + 时序联合（推荐）',
    area: '极速面积预估',
    timing: '纯时序评估 (Post-Synth STA)',
  }
  const mode = ref<keyof typeof modes>('combined')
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
    if (!bridge) throw Error('请更新 ECOS Studio 以启用时序评估。')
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
  const { currentProject, workspaceSession, invalidateWorkspaceResources } =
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
  const workspace = computed(
    () => projectEntry.value?.workspacePath ?? activeWorkspace.value,
  )
  const projectName = computed(
    () => projectEntry.value?.projectName ?? currentProject.value?.name,
  )
  const isActiveTarget = computed(() =>
    Boolean(workspace.value && workspace.value === activeWorkspace.value),
  )
  const activeTargetHandle = computed(() => {
    const session = workspaceSession.value
    return isActiveTarget.value && session.state === 'active'
      ? session.workspaceId
      : undefined
  })
  const pickedDirectory = ref('')
  // The native picker grants a directory as-is. ECC reads RTL from the project root.
  const projectDirectory = computed(() =>
    isActiveTarget.value ? undefined : projectEntry.value?.projectRoot,
  )
  const needsProjectDirectorySelection = computed(() => {
    const path = projectDirectory.value
    return Boolean(
      path && normalizeLocalPath(pickedDirectory.value) !== normalizeLocalPath(path),
    )
  })
  const useProject = ref(!!workspace.value)
  watch(
    () => projectEntry.value?.workspacePath,
    (path) => {
      if (path) useProject.value = true
    },
  )
  const ppaRuns = computed(() =>
    useProject.value && workspace.value ? recentPpa.get(workspace.value) : undefined,
  )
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
  const error = ref(''),
    revision = ref<number>()
  const hasFloorplan = ref(false)
  const canApplyToActiveWorkspace = computed(() =>
    Boolean(activeTargetHandle.value && hasFloorplan.value && revision.value != null),
  )
  const saveError = ref('')
  const locked = computed(() => busy.value || loading.value || saving.value)
  let sequence = 0
  let autoRun = route.query.run === '1'
  function api() {
    const bridge = getDesktopApi().areaEstimate
    if (!bridge) throw Error('请更新 ECOS Studio 以启用面积预估。')
    return bridge
  }
  function message(e: unknown) {
    return e instanceof Error ? e.message : String(e)
  }
  function selectMode(next: keyof typeof modes) {
    if (mode.value === next || locked.value) return
    mode.value = next
    reset()
  }
  function reset() {
    sequence++
    estimate.value = undefined
    timing.value = undefined
    selectedScenario.value = 'recommended'
    updating.value = false
    saveError.value = ''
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
      activeTargetHandle,
      () => (activeTargetHandle.value ? workspaceSession.value.sessionId : undefined),
      useProject,
    ],
    async () => {
      if (busy.value) void cancel()
      busy.value = false
      reset()
      sdc.value = top.value = clock.value = freq.value = ''
      noClock.value = false
      revision.value = undefined
      hasFloorplan.value = false
      loading.value = false
      if (!workspace.value) useProject.value = false
      const handle = activeTargetHandle.value
      if (!useProject.value || !handle) return
      const token = sequence
      loading.value = true
      try {
        const session = workspaceSession.value
        const data = await getWorkspaceRuntimeSnapshotApi(handle)
        if (token !== sequence) return
        if (data.directory !== workspace.value) throw Error('工作区已切换，请重试。')
        revision.value =
          data.engineeringSnapshot?.workspaceRevision ?? session.workspaceRevision
        hasFloorplan.value = data.flow.steps.some(
          (step) => step.name === 'pre_floorplan' || step.name === 'floorplan',
        )
        const p = data.parameters
        top.value = String(p['Top module'] ?? p.top_module ?? '')
        clock.value = String(p.Clock ?? p.clock ?? '')
        freq.value = Number(p['Frequency max [MHz]'] ?? p.frequency_max) || ''
      } catch (e) {
        if (token === sequence) error.value = message(e)
        return
      } finally {
        if (token === sequence) loading.value = false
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
        loading.value = false
        clearFiles()
        pickedDirectory.value = directory.value = path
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
    const workspaceRevision = revision.value
    const directoryToAuthorize = workspacePath ? projectDirectory.value : undefined
    try {
      if (directoryToAuthorize && needsProjectDirectorySelection.value) {
        loading.value = true
        const picked = await api().pickDirectory()
        if (token !== sequence || !picked) return
        pickedDirectory.value = picked
        if (directory.value !== picked) directory.value = ''
        if (normalizeLocalPath(picked) !== normalizeLocalPath(directoryToAuthorize))
          throw Error('请选择上方显示的项目目录。')
        loading.value = false
      }
      busy.value = true
      const source = workspacePath
        ? { workspacePath: directoryToAuthorize ? pickedDirectory.value : workspacePath }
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
        if (workspacePath)
          recordPpa(workspacePath, {
            estimate: summarizePpa(result),
            workspace: workspacePath,
            revision: workspaceRevision,
            targetProfile: request.targetProfile,
          })
      }
    } catch (e) {
      if (token === sequence)
        error.value = message(e).includes('不支持 timing-estimate')
          ? '当前 ECC 不支持 timing-estimate。请更新 ECC 或通过 ECC_TIMING_ESTIMATE_BIN 指定支持时序评估的程序。'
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
  async function apply() {
    const result = estimate.value?.physicalEstimate
    const recommended = result?.scenarios?.[selectedScenario.value].recommendedCoreUtil
    const handle = activeTargetHandle.value
    if (
      !recommended ||
      !canApplyToActiveWorkspace.value ||
      !handle ||
      !useProject.value ||
      revision.value == null ||
      result?.requiresResynthesisForVerification ||
      timing.value?.timingAnalysis.requiresResynthesisForVerification ||
      !!error.value ||
      updating.value ||
      locked.value
    )
      return
    const token = sequence
    saving.value = true
    saveError.value = ''
    const coreUtil = Number(recommended.toFixed(4))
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
        throw Error('未收到工作区更新版本，请刷新后重试。')
      workspaceSession.value.workspaceRevision = revision.value = saved.workspaceRevision
      invalidateWorkspaceResources('all')
      notifications.addNotification({
        title: '已更新工作区配置',
        message: `已将 floorplan.core_util 更新为 ${coreUtil}，已返回工作区（未自动启动流程）。`,
        severity: 'info',
      })
      await router.push('/workspace/home')
    } catch (e) {
      if (token === sequence) saveError.value = message(e)
    } finally {
      saving.value = false
    }
  }

  watch(selectedScenario, () => {
    saveError.value = ''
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
    projectName,
    workspace,
    isActiveTarget,
    needsProjectDirectorySelection,
    canApplyToActiveWorkspace,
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
  }
}
