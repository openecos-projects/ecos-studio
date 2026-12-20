import { defineStore } from 'pinia'
import { computed, onScopeDispose, ref } from 'vue'
import type {
  EcosupComponentProgress,
  EcosupEvent,
  EcosupPlan,
  EcosupRequest,
  EcosupSelection,
  EcosupState,
  EcosupSuite,
  EcosupTask,
  EcosupTaskOperation,
  EcosupTaskOrigin,
  EcosupTaskResult,
  PdkAddition,
} from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { applyLegacyProgress } from './ecosupLegacy'

type Options = Omit<Extract<EcosupRequest, { action: 'resolve' | 'install' }>, 'action'>
type Operation =
  | (Options & { action: 'resolve' | 'install' })
  | Extract<EcosupRequest, { action: 'add' }>
  | { action: 'doctor' | 'checkUpdates' }

export const useEcosupStore = defineStore('ecosup', () => {
  const state = ref<EcosupState>({ available: false, dataRoot: '', mode: 'unavailable' })
  const localPending = ref(false)
  const activeTask = computed(() => state.value.activeTask)
  const busy = computed(() => Boolean(activeTask.value) || localPending.value)
  const mode = computed(
    () => state.value.mode ?? (state.value.available ? 'ecosup' : 'unavailable'),
  )
  const unsupportedPlatform = computed(
    () =>
      mode.value === 'unavailable' &&
      !!state.value.platform &&
      state.value.platform !== 'linux',
  )
  const available = computed(() => state.value.available)
  const discovery = computed(() => state.value.discovery)
  const migration = computed(() => state.value.migration)
  const selection = computed(() => state.value.selection)
  const updateInfo = computed(() => state.value.updateInfo)
  const lastResult = computed(() => state.value.lastResult)
  // Main drops rejected plans on completion. Keep their disk estimates visible.
  const rejectedPlan = ref<EcosupPlan>()
  const invalidatedPlanId = ref<string>()
  const preview = computed(() => {
    const plan = state.value.preview
    return (
      activeTask.value?.plan ??
      rejectedPlan.value ??
      (plan?.planId === invalidatedPlanId.value ? undefined : plan)
    )
  })
  const installed = computed(() => migration.value ?? selection.value)
  const draft = ref<Options>({})
  const choices = computed<EcosupSelection>(() => {
    const base = installed.value
    return {
      tier:
        draft.value.tier ??
        base?.tier ??
        state.value.tier ??
        (migration.value || base?.eccOnly || state.value.snapshot
          ? undefined
          : 'standard'),
      withAgent: Boolean(base?.withAgent || draft.value.withAgent),
      withCpuSim: Boolean(base?.withCpuSim || draft.value.withCpuSim),
      ccs: base?.ccs ?? [],
      eccOnly: !draft.value.tier && Boolean(base?.eccOnly),
    }
  })
  const reviewed = ref<Options>()
  const readyToInstall = computed(() =>
    Boolean(
      reviewed.value &&
      preview.value?.diskOk !== false &&
      reviewed.value.planId === (state.value.preview?.planId || undefined),
    ),
  )
  const completion = ref(0)
  let lastRevision = 0
  let snapshots = false
  let sequence = 0
  let operation: EcosupTaskOperation | undefined
  let unsubscribe: (() => void) | undefined

  function apply(next: EcosupState) {
    const revision = next.revision ?? 0
    if (revision < lastRevision) return
    lastRevision = revision
    if (next.activeTask?.plan)
      rejectedPlan.value = next.activeTask.plan.diskOk ? undefined : next.activeTask.plan
    else if (next.preview) rejectedPlan.value = undefined
    const result = next.lastResult
    if (
      result?.taskId !== lastResult.value?.taskId &&
      result?.outcome === 'succeeded' &&
      (result.operation === 'install' || result.operation === 'add')
    ) {
      completion.value++
      draft.value = {}
      reviewed.value = undefined
    }
    state.value = { ...next }
  }

  function finish(
    outcome: EcosupTaskResult['outcome'],
    message?: string,
    extra?: Partial<EcosupTaskResult>,
  ) {
    const task = activeTask.value
    apply({
      ...state.value,
      activeTask: undefined,
      lastResult: {
        taskId: task?.taskId ?? 'local-' + ++sequence,
        operation: task?.operation ?? operation ?? 'install',
        outcome,
        message,
        completedAt: new Date().toISOString(),
        ...extra,
      },
    })
  }

  function progress(event: EcosupEvent) {
    if (event.event === 'state') {
      snapshots = true
      apply(event.state)
      return
    }
    // Main also forwards raw engine events after publishing the corresponding state.
    if (snapshots) return
    switch (event.event) {
      case 'missing':
        state.value = { ...state.value, missing: event.tier, missingFiles: event.files }
        return
      case 'error':
        finish(/cancel|abort/i.test(event.code) ? 'cancelled' : 'failed', event.message, {
          code: event.code,
          previousActivePreserved: event.previous_active_preserved,
          previousActiveState: event.previous_active_state,
          taxonomyCode: event.taxonomy_code,
        })
        return
      case 'complete':
        if (event.profile) state.value.profile = event.profile
        if (event.pdk_profile) state.value.missing = undefined
        if (event.ok || activeTask.value || !lastResult.value)
          finish(event.ok ? 'succeeded' : 'failed')
        if (event.ok && !localPending.value) void refresh()
        return
      default: {
        const task: EcosupTask = activeTask.value ?? {
          taskId: 'legacy-' + ++sequence,
          operation: operation ?? 'install',
          origin: 'pdk',
          revision: 0,
          components: {},
          downloadedBytes: 0,
          totalBytes: 0,
          phase: 'resolving',
          cancellable: true,
        }
        applyLegacyProgress(task, event, choices.value)
        if (task.plan?.diskOk === false) rejectedPlan.value = task.plan
        state.value.activeTask = task
      }
    }
  }
  function connect() {
    const api = getOptionalDesktopApi()?.ecosup
    if (api && !unsubscribe) unsubscribe = api.onProgress(progress) ?? (() => {})
    return api
  }
  onScopeDispose(() => unsubscribe?.())

  async function refresh() {
    const api = connect()
    if (!api) return
    const before = sequence
    try {
      const next = await api.run({ action: 'status' })
      if (
        !next ||
        (next.revision === undefined && (before !== sequence || activeTask.value))
      )
        return
      apply(next)
    } catch (error) {
      if (mode.value === 'detecting')
        state.value = { available: false, dataRoot: '', mode: 'unavailable' }
      if (!busy.value) finish('failed', String(error))
    }
  }

  async function run(request: Operation) {
    if (busy.value) return false
    localPending.value = true
    operation = request.action
    const previous = lastResult.value
    sequence++
    try {
      const api = connect()
      if (!api) return false
      const next = await api.run(request)
      const plan = activeTask.value?.plan
      if (!snapshots && next.revision === undefined) {
        const terminal = lastResult.value !== previous
        apply({
          ...next,
          preview: next.preview ?? (request.action === 'resolve' ? plan : undefined),
          lastResult: next.lastResult ?? (terminal ? lastResult.value : undefined),
        })
        if (!lastResult.value && next.available && !next.activeTask) finish('succeeded')
      } else apply(next)
      return (
        available.value &&
        !activeTask.value &&
        (!lastResult.value || lastResult.value.outcome === 'succeeded')
      )
    } catch (error) {
      // A rejected IPC call may follow an authoritative recovery/cancellation result.
      if (
        lastResult.value?.taskId === previous?.taskId &&
        (!activeTask.value || !snapshots)
      )
        finish('failed', String(error))
      return false
    } finally {
      operation = undefined
      localPending.value = false
    }
  }

  function choose(options: Pick<Options, 'tier' | 'withAgent' | 'withCpuSim'>) {
    if (busy.value) return
    rejectedPlan.value = undefined
    invalidatedPlanId.value = state.value.preview?.planId
    draft.value = { ...draft.value, ...options }
    reviewed.value = undefined
  }
  function planOptions(origin?: EcosupTaskOrigin): Options {
    const { tier, withAgent, withCpuSim } = choices.value
    const preserve =
      !draft.value.tier &&
      Boolean(migration.value || selection.value?.eccOnly || state.value.snapshot)
    return {
      ...(preserve ? { preservePdk: true } : { tier }),
      ...(withAgent && { withAgent }),
      ...(withCpuSim && { withCpuSim }),
      ...(origin && { origin }),
    }
  }
  async function resolve(options: Options = planOptions()) {
    if (busy.value) return false
    reviewed.value = undefined
    rejectedPlan.value = undefined
    if (!(await run({ ...options, action: 'resolve' }))) return false
    const planId = state.value.preview?.planId
    if (!planId && state.value.revision !== undefined) return false
    invalidatedPlanId.value = undefined
    reviewed.value = { ...options, ...(planId && { planId }) }
    return true
  }
  function install(options: Options = reviewed.value ?? planOptions()) {
    if (busy.value) return false
    reviewed.value = undefined
    return run({ ...options, action: 'install' })
  }
  function requestSuitePreview(suite: EcosupSuite) {
    if (busy.value) return
    choose({ withAgent: suite === 'agent', withCpuSim: suite === 'cpu-sim' })
    return resolve(planOptions('suite'))
  }
  function reviewMigration() {
    choose({ tier: undefined })
    return resolve(planOptions('migration'))
  }
  function add(tier: PdkAddition, origin?: EcosupTaskOrigin) {
    return run({ action: 'add', tier, ...(origin && { origin }) })
  }
  const doctor = () => run({ action: 'doctor' })
  const checkUpdates = () => run({ action: 'checkUpdates' })
  async function cancel(taskId = activeTask.value?.taskId) {
    const task = activeTask.value
    if (!task?.cancellable || task.taskId !== taskId) return
    try {
      const next = await connect()?.run({ action: 'cancel', taskId })
      if (next) apply(next)
    } catch {
      await refresh()
    }
  }

  function componentProgressFor(resourceId: string): EcosupComponentProgress | undefined {
    const task = activeTask.value
    if (!task || !['install', 'add'].includes(task.operation)) return
    if (resourceId.startsWith('tool:')) {
      const component = task.components[resourceId.slice(5)]
      if (component && !['pending', 'reused'].includes(component.status)) return component
    }
    if (!resourceId.startsWith('pdk:ics55')) return
    const parts = Object.values(task.components).filter(
      (c) => c.id.startsWith('pdk_pkg:') && c.action === 'download',
    )
    const current =
      parts.find((c) => c.id === task.currentComponent) ??
      parts.find((c) => c.status !== 'pending')
    if (!current) return
    return {
      ...current,
      downloadedBytes: parts.reduce((sum, c) => sum + c.downloadedBytes, 0),
      totalBytes: parts.reduce((sum, c) => sum + c.totalBytes, 0),
    }
  }

  if (getOptionalDesktopApi()?.ecosup) {
    state.value.mode = 'detecting'
    void refresh()
  }
  return {
    state,
    mode,
    unsupportedPlatform,
    available,
    busy,
    activeTask,
    preview,
    lastResult,
    discovery,
    migration,
    updateInfo,
    selection,
    choices,
    installed,
    choose,
    readyToInstall,
    completion,
    refresh,
    resolve,
    install,
    add,
    doctor,
    checkUpdates,
    cancel,
    requestSuitePreview,
    reviewMigration,
    componentProgressFor,
  }
})
