import { ui } from '@/i18n/messages'
import { computed, ref, shallowRef, toValue, watch, type MaybeRefOrGetter } from 'vue'
import {
  joinLocalPath,
  type LocalRtlImportMode,
  type LocalRtlInspectResult,
} from '@ecos-studio/shared'
import { aiWorkspaceApi } from '@/api/aiWorkspace'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useLocalProject, type LocalProjectLaunchMode } from '../useLocalProject'

export interface SimpleIntakeExistingProject {
  projectRoot: string
  projectName: string
  workspaceName?: string
  workspaceNameLocked?: boolean
  topModule?: string
  clockPort?: string
  frequencyMhz?: number
  mpc?: boolean
  loading?: boolean
}

const WORKSPACE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/

export function useLocalRtlIntake(
  close: () => void,
  existingProject?: MaybeRefOrGetter<SimpleIntakeExistingProject | null | undefined>,
) {
  const { runAllFlow } = useFlowRunner()
  const { busy, error, target, name, created, suggestName, perform, pickTarget, open } =
    useLocalProject(close, { runAllFlow })

  const projectContext = computed(() => toValue(existingProject) ?? null)
  const sourceOrigin = ref<'project' | 'external'>(
    projectContext.value?.projectRoot ? 'project' : 'external',
  )
  const usingProjectSource = computed(
    () =>
      Boolean(projectContext.value?.projectRoot?.trim()) &&
      sourceOrigin.value === 'project',
  )
  const projectLoading = computed(() =>
    Boolean(usingProjectSource.value && projectContext.value?.loading),
  )

  const workspaceId = ref(projectContext.value?.workspaceName ?? '')
  const workspaceIdLocked = computed(() =>
    Boolean(usingProjectSource.value && projectContext.value?.workspaceNameLocked),
  )
  const workspaceIdValid = computed(
    () =>
      !usingProjectSource.value ||
      !workspaceId.value.trim() ||
      WORKSPACE_ID_RE.test(workspaceId.value.trim()),
  )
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
  const activeStep = computed(() =>
    (usingProjectSource.value || paths.value.length) && report.value ? 2 : 1,
  )
  const valid = computed(
    () =>
      (usingProjectSource.value ? workspaceIdValid.value : Boolean(name.value.trim())) &&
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
      return ui('未识别到有效的可综合顶层模块，请检查所选 RTL 文件或调整顶层模块。')
    if (
      mpc.value &&
      (!report.value.mpc66Check?.passed || noClock.value || clock.value !== 'clock')
    )
      return ui(
        '当前设计未满足 MPC66 v1 五端口与 clock 时钟契约，可在下方取消 MPC66 检查或修改源码。',
      )
    if (!noClock.value && !clock.value.trim())
      return ui(
        '未自动识别到时钟端口，请在“更多选项”中填写时钟端口名或勾选“无时钟（组合逻辑）”。',
      )
    if (!noClock.value && !(frequency.value > 0))
      return ui('请在“更多选项”中填写大于 0 的目标频率 (MHz)。')
    if (usingProjectSource.value && !workspaceIdValid.value)
      return ui('工作区名称仅支持英文字母、数字、._-，且须以字母或数字开头。')
    if (!usingProjectSource.value && !name.value.trim())
      return ui('请在“更多选项”中填写工程名。')
    return ''
  })
  const advancedSummary = computed(() => {
    const parts = usingProjectSource.value
      ? [
          ui(
            '复用项目 {0}',
            projectContext.value?.projectName || name.value.trim() || ui('当前项目'),
          ),
          ui('工作区 {0}', workspaceId.value.trim() || ui('自动编号')),
        ]
      : [
          mode.value === 'reference' ? ui('原位引用') : ui('复制隔离'),
          name.value.trim() ? ui('工程 {0}', name.value.trim()) : ui('自动命名'),
        ]
    parts.push(
      noClock.value
        ? ui('无时钟')
        : clock.value.trim()
          ? `${clock.value.trim()} · ${frequency.value} MHz`
          : ui('时钟待确认'),
    )
    if (mpc.value) parts.push('MPC66')
    return parts.join(' · ')
  })

  let inspectGeneration = 0
  async function inspect(change: 'source' | 'top' | 'contract') {
    const generation = ++inspectGeneration
    const isProject = usingProjectSource.value
    const project = isProject ? projectContext.value : null
    const request =
      isProject && project
        ? {
            projectRoot: project.projectRoot,
            sourcePaths: [] as string[],
            topModule: change === 'source' ? undefined : top.value || undefined,
            mpcContract: mpc.value ? ('mpc66_v1' as const) : ('generic' as const),
          }
        : {
            sourcePaths: paths.value,
            topModule: top.value || undefined,
            mpcContract: mpc.value ? ('mpc66_v1' as const) : ('generic' as const),
          }
    inspection.value = undefined
    const first = await aiWorkspaceApi.inspectLocalRtl({
      ...request,
      runVerification: false,
    })
    if (generation !== inspectGeneration) return
    inspection.value = first
    const structure = first.report.structure
    if (change !== 'contract') {
      if (isProject && project && change === 'source') {
        const preferredTop = project.topModule?.trim()
        top.value =
          preferredTop && structure.topCandidates.includes(preferredTop)
            ? preferredTop
            : (structure.recommendedTop ?? '')
        const preferredClock = project.clockPort?.trim()
        noClock.value = preferredClock ? false : structure.noClockRecommended
        clock.value = noClock.value ? '' : preferredClock || structure.clockPort || ''
        if (project.frequencyMhz && project.frequencyMhz > 0) {
          frequency.value = project.frequencyMhz
        }
        mpc.value = Boolean(project.mpc || structure.mpc66Detected)
        name.value = project.projectName || name.value
        if (project.workspaceName) workspaceId.value = project.workspaceName
      } else {
        top.value = structure.recommendedTop ?? ''
        clock.value = structure.clockPort ?? ''
        noClock.value = structure.noClockRecommended
        mpc.value = structure.mpc66Detected
        if (change === 'source') suggestName(top.value)
      }
      if (structure.state === 'pass' && !noClock.value && !clock.value.trim()) {
        advancedOpen.value = true
      }
    }
    if (!top.value || structure.state !== 'pass') return
    verifying.value = true
    try {
      const verified = await aiWorkspaceApi.inspectLocalRtl({
        ...(isProject && project
          ? { projectRoot: project.projectRoot, sourcePaths: [] as string[] }
          : { sourcePaths: paths.value }),
        topModule: top.value,
        mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
        runVerification: true,
        ppaPreflight: ppaPreflight.value,
        targetFrequencyMhz: frequency.value || undefined,
      })
      if (generation === inspectGeneration) {
        inspection.value = verified
      }
    } finally {
      if (generation === inspectGeneration) verifying.value = false
    }
  }

  let inspectedProjectRoot = ''
  watch(
    () => ({
      root: projectContext.value?.projectRoot?.trim() ?? '',
      loading: Boolean(projectContext.value?.loading),
      workspaceName: projectContext.value?.workspaceName ?? '',
      projectName: projectContext.value?.projectName ?? '',
    }),
    (next, prev) => {
      if (!next.root) {
        if (prev?.root && sourceOrigin.value === 'project') {
          sourceOrigin.value = 'external'
          inspectedProjectRoot = ''
          inspection.value = undefined
        }
        return
      }
      if (next.root !== prev?.root) {
        sourceOrigin.value = 'project'
        inspectedProjectRoot = ''
        paths.value = []
        created.value = undefined
        workspaceId.value = next.workspaceName
        name.value = next.projectName
        top.value = ''
        mpc.value = false
        advancedOpen.value = false
      } else {
        if (next.workspaceName && !workspaceId.value) {
          workspaceId.value = next.workspaceName
        }
        if (next.projectName && sourceOrigin.value === 'project') {
          name.value = next.projectName
        }
      }
      if (next.loading || sourceOrigin.value !== 'project') return
      if (inspectedProjectRoot === next.root) return
      inspectedProjectRoot = next.root
      void perform(() => inspect('source'))
    },
    { immediate: true },
  )

  function useProjectRtl() {
    const project = projectContext.value
    if (!project?.projectRoot?.trim()) return
    return perform(async () => {
      sourceOrigin.value = 'project'
      inspectedProjectRoot = project.projectRoot.trim()
      paths.value = []
      top.value = ''
      mpc.value = false
      advancedOpen.value = false
      name.value = project.projectName
      if (project.workspaceName) workspaceId.value = project.workspaceName
      await inspect('source')
    })
  }

  function pick(kind: 'files' | 'directory') {
    return perform(async () => {
      const result = await aiWorkspaceApi.pickLocalRtl({ kind })
      if (result.canceled || !result.paths.length) return
      sourceOrigin.value = 'external'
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
      if (!valid.value) return
      if (usingProjectSource.value && projectContext.value) {
        const project = projectContext.value
        name.value = project.projectName || name.value
        lastLaunchMode.value = launchMode
        const result = await aiWorkspaceApi.createProjectFromIntake({
          projectName: project.projectName || name.value.trim(),
          targetDirectory: project.projectRoot,
          existingProjectRoot: project.projectRoot,
          ...(workspaceId.value.trim() ? { workspaceId: workspaceId.value.trim() } : {}),
          importMode: 'reference',
          sourcePaths: [],
          topModule: top.value,
          noClock: noClock.value,
          ...(!noClock.value
            ? { clockPort: clock.value.trim(), frequencyMhz: frequency.value }
            : {}),
          mpcContract: mpc.value ? 'mpc66_v1' : 'generic',
        })
        await open(result, launchMode)
        return
      }
      if (!target.value && !(await pickTarget(suggestedParent.value))) return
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
    projectContext,
    usingProjectSource,
    projectLoading,
    workspaceId,
    workspaceIdLocked,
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
    useProjectRtl,
    create,
  }
}
