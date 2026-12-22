import { computed, ref, shallowRef } from 'vue'
import {
  joinLocalPath,
  type LocalRtlImportMode,
  type LocalRtlInspectResult,
} from '@ecos-studio/shared'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useLocalProject, type LocalProjectLaunchMode } from '../useLocalProject'

export function useLocalRtlIntake(close: () => void) {
  const { runAllFlow } = useFlowRunner()
  const { busy, error, target, name, created, suggestName, perform, pickTarget, open } =
    useLocalProject(close, { runAllFlow })

  const paths = shallowRef<string[]>([])
  const mode = ref<LocalRtlImportMode>('reference')
  const inspection = shallowRef<LocalRtlInspectResult>()
  const top = ref('')
  const clock = ref('')
  const noClock = ref(false)
  const frequency = ref(100)
  const mpc = ref(false)
  const ppaPreflight = ref(false)
  const verifying = ref(false)
  const advancedOpen = ref(false)
  const lastLaunchMode = ref<LocalProjectLaunchMode>('run')

  const report = computed(() => inspection.value?.report)
  const topCandidates = computed(() => report.value?.structure.topCandidates ?? [])
  const hasMultipleTopCandidates = computed(() => topCandidates.value.length > 1)
  const suggestedParent = computed(() =>
    paths.value[0] ? joinLocalPath(paths.value[0], '..') : '',
  )
  const activeStep = computed(() => (paths.value.length && report.value ? 2 : 1))
  const valid = computed(
    () =>
      Boolean(name.value.trim()) &&
      report.value?.structure.state === 'pass' &&
      (!mpc.value ||
        (Boolean(report.value.mpc66Check?.passed) &&
          !noClock.value &&
          clock.value === 'clock')) &&
      (noClock.value || (Boolean(clock.value.trim()) && frequency.value > 0)),
  )
  const attentionReason = computed(() => {
    if (!report.value) return ''
    if (report.value.structure.state !== 'pass')
      return '未识别到有效的可综合顶层模块，请检查所选 RTL 文件或调整顶层模块。'
    if (
      mpc.value &&
      (!report.value.mpc66Check?.passed || noClock.value || clock.value !== 'clock')
    )
      return '当前设计未满足 MPC66 v1 五端口与 clock 时钟契约，可在下方取消 MPC66 检查或修改源码。'
    if (!noClock.value && !clock.value.trim())
      return '未自动识别到时钟端口，请在“更多选项”中填写时钟端口名或勾选“无时钟（组合逻辑）”。'
    if (!noClock.value && !(frequency.value > 0))
      return '请在“更多选项”中填写大于 0 的目标频率 (MHz)。'
    if (!name.value.trim()) return '请在“更多选项”中填写工程名。'
    return ''
  })
  const advancedSummary = computed(() => {
    const parts = [
      mode.value === 'reference' ? '原位引用' : '复制隔离',
      name.value.trim() ? `工程 ${name.value.trim()}` : '自动命名',
      noClock.value
        ? '无时钟'
        : clock.value.trim()
          ? `${clock.value.trim()} · ${frequency.value} MHz`
          : '时钟待确认',
    ]
    if (mpc.value) parts.push('MPC66')
    return parts.join(' · ')
  })

  async function inspect(change: 'source' | 'top' | 'contract') {
    const request = {
      sourcePaths: paths.value,
      topModule: top.value || undefined,
      mpcContract: mpc.value ? ('mpc66_v1' as const) : ('generic' as const),
    }
    inspection.value = undefined
    const first = await aiWorkspaceApi.inspectLocalRtl({
      ...request,
      runVerification: false,
    })
    inspection.value = first
    const structure = first.report.structure
    if (change !== 'contract') {
      top.value = structure.recommendedTop ?? ''
      clock.value = structure.clockPort ?? ''
      noClock.value = structure.noClockRecommended
      mpc.value = structure.mpc66Detected
      if (change === 'source') suggestName(top.value)
      if (structure.state === 'pass' && !noClock.value && !clock.value.trim()) {
        advancedOpen.value = true
      }
    }
    if (!top.value || structure.state !== 'pass') return
    verifying.value = true
    try {
      inspection.value = await aiWorkspaceApi.inspectLocalRtl({
        sourcePaths: paths.value,
        topModule: top.value,
        mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
        runVerification: true,
        ppaPreflight: ppaPreflight.value,
        targetFrequencyMhz: frequency.value || undefined,
      })
    } finally {
      verifying.value = false
    }
  }

  function pick(kind: 'files' | 'directory') {
    return perform(async () => {
      const result = await aiWorkspaceApi.pickLocalRtl({ kind })
      if (result.canceled || !result.paths.length) return
      paths.value = result.paths
      top.value = ''
      mpc.value = false
      advancedOpen.value = false
      await inspect('source')
    })
  }

  function create(launchMode: LocalProjectLaunchMode = 'run') {
    return perform(async () => {
      if (created.value) {
        const retryMode = launchMode === 'autopilot' ? 'autopilot' : lastLaunchMode.value
        return open(created.value, retryMode)
      }
      if (!valid.value || (!target.value && !(await pickTarget(suggestedParent.value))))
        return
      const autopilot = launchMode === 'autopilot'
      lastLaunchMode.value = launchMode
      const result = await aiWorkspaceApi.createProjectFromIntake({
        projectName: name.value.trim(),
        targetDirectory: target.value,
        importMode: autopilot ? 'copy' : mode.value,
        sourcePaths: paths.value,
        topModule: top.value,
        noClock: noClock.value,
        ...(!noClock.value
          ? { clockPort: clock.value.trim(), frequencyMhz: frequency.value }
          : {}),
        mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
      })
      if (autopilot) mode.value = 'copy'
      await open(result, launchMode)
    })
  }

  return {
    busy,
    error,
    target,
    name,
    created,
    paths,
    mode,
    inspection,
    top,
    clock,
    noClock,
    frequency,
    mpc,
    ppaPreflight,
    verifying,
    advancedOpen,
    report,
    topCandidates,
    hasMultipleTopCandidates,
    suggestedParent,
    activeStep,
    valid,
    attentionReason,
    advancedSummary,
    perform,
    pickTarget,
    inspect,
    pick,
    create,
  }
}
