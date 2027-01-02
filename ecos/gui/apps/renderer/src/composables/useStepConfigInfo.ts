import { stepTitleFor } from '@/i18n/steps'

import { ui } from '@/i18n/messages'
import { computed, nextTick, ref, unref, watch, type Ref } from 'vue'
import { useRoute } from 'vue-router'
import { sameFlowStepName, StepEnum } from '@/api/type'
import {
  readWorkspaceStepConfigurationApi,
  updateWorkspaceStepConfigurationApi,
} from '@/api/workspace'
import { useWorkspace } from '@/composables/useWorkspace'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { isFlowExecutionActiveForWorkspace } from './useFlowRunner'
import type { EccWorkspaceParameterRecord } from '@ecos-studio/shared'
import {
  cloneParameterValue as deepClone,
  formatExternalConflicts,
  parameterValueSignature,
  toStepParameterMeta,
  type StepParameterMeta,
} from '@/components/step-config/stepConfigMetadata'
import {
  externalParameterConflicts,
  restoredInheritedParameters,
  runtimeConfigurationStep,
  splitStepParameterPatch,
  type createStepConfigSession,
  type StagedParameterChange,
} from '@/components/step-config/stepConfigSession'
import { useI18n } from '@/i18n'
import { isHiddenStepParameter } from '@/utils/stepConfigParameterVisibility'

const stepEnumValues = Object.values(StepEnum)
const FLOW_RUNNING_SAVE_BLOCKED_MESSAGE =
  'Flow is running. Configuration is read-only until the current run finishes.'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function getStepEnumFromPath(path: string): StepEnum | undefined {
  return stepEnumValues.find((step) => step.toLowerCase() === path.toLowerCase())
}

function prettyJsonOrRaw(text: string | null): string {
  if (text == null || text === '') return ''
  try {
    return JSON.stringify(JSON.parse(text), null, 2)
  } catch {
    return text
  }
}

function stableJsonSig(value: unknown): string {
  try {
    return parameterValueSignature(value) ?? ''
  } catch {
    return ''
  }
}

function parameterValues(records: unknown[]): Record<string, unknown> | null {
  const values: Record<string, unknown> = {}
  for (const record of records) {
    if (!isRecord(record) || typeof record.param !== 'string' || !('value' in record)) {
      return null
    }
    values[record.param] = record.value
  }
  return values
}

function parameterDescriptions(records: unknown[]): Record<string, string> {
  return Object.fromEntries(
    records.flatMap((record) => {
      if (
        !isRecord(record) ||
        typeof record.param !== 'string' ||
        typeof record.description !== 'string'
      ) {
        return []
      }
      return [[record.param, record.description]]
    }),
  )
}

function parameterTypes(records: unknown[]): Record<string, string> {
  return Object.fromEntries(
    records.flatMap((record) => {
      if (
        !isRecord(record) ||
        typeof record.param !== 'string' ||
        typeof record.type !== 'string'
      ) {
        return []
      }
      return [[record.param, record.type]]
    }),
  )
}

export function useStepConfigInfo(
  stepOverride?: StepEnum | Ref<StepEnum | undefined>,
  stagedSession?: ReturnType<typeof createStepConfigSession>,
  projectedStepId?: Readonly<Ref<string | undefined>>,
) {
  const route = useRoute()
  const { t } = useI18n()
  const { currentProject, showToast, workspaceSession } = useWorkspace()
  const workspaceLifecycle = useWorkspaceLifecycle()
  const { resourceVersions } = workspaceLifecycle

  /** Must be true before first watch; otherwise the UI can hit the "has data" branch with nothing rendered. */
  const loading = ref(true)
  const error = ref<string | null>(null)
  const info = ref<Record<string, unknown> | null>(null)
  const workspaceRevision = ref<number | null>(null)
  const persistedStepId = ref<string | null>(null)
  let draftBaseRevision: number | null = null
  let loadedSessionId: string | null = null
  let localReloadPatch: Record<string, unknown> | undefined
  let localReloadBaseline: Record<string, unknown> | undefined
  const runtimeMessages = ref<string[]>([])
  const responseKind = ref<'idle' | 'success' | 'warning' | 'failed' | 'error'>('idle')

  const stepConfigPathResolved = ref<string | null>(null)
  const stepConfigRaw = ref<string | null>(null)
  const stepConfigReadError = ref<string | null>(null)
  const stepConfigParameterDescriptions = ref<Record<string, string>>({})
  const stepConfigParameterTypes = ref<Record<string, string>>({})
  const stepConfigParameterMeta = ref<Record<string, StepParameterMeta>>({})

  /** Editable draft, synchronized with the selected ECC step projection. */
  const stepConfigDraft = ref<unknown | null>(null)
  const stepConfigCommittedDraft = ref<Record<string, unknown> | null>(null)
  const stepConfigBaselineSig = ref('')

  /** Text draft when JSON is invalid */
  const stepConfigTextDraft = ref('')
  const stepConfigTextBaseline = ref('')

  const isSavingStepConfig = ref(false)
  const activeStepConfigSave = ref<symbol | null>(null)
  const stepConfigSaveError = ref<string | null>(null)
  // Specialized editors add empty containers during their first render.
  let initialEditorDraftPending = false
  let stepConfigEditorMounted = false
  const isMutationLocked = computed(() =>
    isFlowExecutionActiveForWorkspace(currentProject.value?.path),
  )
  let activeRefetchToken: symbol | null = null
  let lastLoadedStep: StepEnum | null = null

  const currentStep = computed(() => {
    const explicitStep = unref(stepOverride)
    if (explicitStep) return explicitStep
    const pathParts = route.path.split('/')
    const segment = pathParts[pathParts.length - 1] || ''
    return getStepEnumFromPath(segment)
  })

  // Floorplan is a combined Studio configuration view. ECC persists its
  // shared parameters on the first real floorplan stage.
  const runtimeStep = computed(
    () => currentStep.value && runtimeConfigurationStep(currentStep.value),
  )

  const hasFlowStep = computed(() => currentStep.value !== undefined)

  async function fetchStepConfiguration() {
    const stepEnum = currentStep.value
    const runtimeStepEnum =
      persistedStepId.value &&
      lastLoadedStep === stepEnum &&
      loadedSessionId === workspaceLifecycle.currentSessionId.value
        ? persistedStepId.value
        : (projectedStepId?.value ?? runtimeStep.value)
    const sessionId = workspaceLifecycle.currentSessionId.value
    const refetchToken = Symbol('step-config-refetch')
    activeRefetchToken = refetchToken
    const workspaceId = workspaceSession.value.workspaceId
    const projectPath = currentProject.value?.path
    const isCurrent = () =>
      workspaceLifecycle.isCurrentSession(sessionId) &&
      workspaceSession.value.workspaceId === workspaceId &&
      currentProject.value?.path === projectPath
    const isLatestRefetch = () => activeRefetchToken === refetchToken
    const canApply = () => isCurrent() && isLatestRefetch()
    if (!stepEnum || !runtimeStepEnum) {
      info.value = null
      error.value = null
      workspaceRevision.value = null
      runtimeMessages.value = []
      responseKind.value = 'idle'
      clearFileState()
      lastLoadedStep = null
      loading.value = false
      return
    }

    loading.value = lastLoadedStep !== stepEnum || loadedSessionId !== sessionId
    error.value = null
    workspaceRevision.value = null
    runtimeMessages.value = []
    if (loading.value) {
      clearFileState()
    }

    try {
      const response = await workspaceLifecycle.runForSession(sessionId, async () => {
        const session = workspaceSession.value
        if (!currentProject.value?.path) throw new Error('Workspace path is unavailable.')
        if (session.state !== 'active' || !session.workspaceId) {
          return null
        }
        return await readWorkspaceStepConfigurationApi({
          step: runtimeStepEnum,
          workspaceHandle: session.workspaceId,
        })
      })
      if (!canApply()) return
      if (!response) {
        info.value = null
        const waiting = ['validating', 'loading', 'switching'].includes(
          workspaceSession.value.state,
        )
        responseKind.value = waiting ? 'warning' : 'error'
        error.value = waiting ? null : 'Workspace Session is unavailable.'
        runtimeMessages.value = waiting ? ['Waiting for Workspace Session.'] : []
        clearFileState()
        lastLoadedStep = null
        return
      }
      if (
        (response.status === 'available' || response.status === 'missing') &&
        (typeof response.workspaceId !== 'string' ||
          typeof response.workspaceRevision !== 'number' ||
          !Number.isInteger(response.workspaceRevision) ||
          response.workspaceRevision < 1)
      ) {
        responseKind.value = 'error'
        info.value = null
        error.value = 'Step configuration response has no valid Workspace identity.'
        clearFileState()
        return
      }
      const responseStep = response.stepId ?? response.step
      if (!sameFlowStepName(responseStep, runtimeStepEnum)) {
        responseKind.value = 'error'
        info.value = null
        error.value = 'Step configuration response belongs to another Flow Step.'
        clearFileState()
        return
      }
      const currentRevision = workspaceSession.value.workspaceRevision
      if (
        typeof response.workspaceRevision === 'number' &&
        typeof currentRevision === 'number' &&
        response.workspaceRevision !== currentRevision
      ) {
        responseKind.value = 'error'
        info.value = null
        error.value = 'Step configuration response belongs to another Workspace Revision.'
        clearFileState()
        return
      }
      if (response.status === 'available' && Array.isArray(response.parameters)) {
        const hasGeometryMode = response.parameters.some(
          (record) => isRecord(record) && record.param === 'geometry.mode',
        )
        const visibleParameters = response.parameters.filter(
          (record) =>
            !isRecord(record) || !isHiddenStepParameter(record.param, hasGeometryMode),
        )
        const parameters = parameterValues(visibleParameters)
        if (parameters === null) {
          responseKind.value = 'error'
          info.value = null
          error.value = 'Step configuration response is invalid.'
          clearFileState()
          return
        }
        stepConfigParameterDescriptions.value = parameterDescriptions(visibleParameters)
        stepConfigParameterTypes.value = parameterTypes(visibleParameters)
        stepConfigParameterMeta.value = Object.fromEntries(
          (visibleParameters as EccWorkspaceParameterRecord[]).map((record) => [
            record.param,
            toStepParameterMeta(record),
          ]),
        )
        const exactStepId = response.stepId
        if (
          !stagedSession &&
          isRecord(stepConfigDraft.value) &&
          !isSavingStepConfig.value
        ) {
          const previous = stepConfigCommittedDraft.value ?? {}
          localReloadPatch = editablePatch(stepConfigDraft.value, previous)
          localReloadBaseline = Object.fromEntries(
            Object.keys(localReloadPatch).map((key) => [key, previous[key]]),
          )
          if (!Object.keys(localReloadPatch).length)
            draftBaseRevision = response.workspaceRevision
        } else {
          draftBaseRevision = response.workspaceRevision
        }
        persistedStepId.value = exactStepId
        loadedSessionId = sessionId
        stagedSession?.load(
          stepEnum,
          exactStepId,
          response.workspaceRevision,
          parameters,
          stepConfigParameterMeta.value,
        )
        const payload = {
          parameters,
          stepId: response.stepId ?? response.step,
        }
        responseKind.value = 'success'
        workspaceRevision.value = response.workspaceRevision
        info.value = payload
        await loadStepConfigFileFromInfo(payload, sessionId, refetchToken)
        if (canApply()) {
          if (localReloadPatch) syncDraftFromRaw()
          lastLoadedStep = stepEnum
          return response
        }
        return
      }

      if (response.status === 'missing' || response.status === 'unavailable') {
        info.value = {}
        responseKind.value = 'warning'
        runtimeMessages.value = [
          response.reason === 'step_configuration_unavailable'
            ? 'This Flow Step has no configurable parameters.'
            : `Step configuration unavailable: ${response.reason}`,
        ]
        workspaceRevision.value = response.workspaceRevision ?? null
        clearFileState()
        lastLoadedStep = stepEnum
        return
      }

      responseKind.value = 'error'
      info.value = null
      error.value = 'Failed to load step configuration'
      clearFileState()
    } catch (e) {
      if (!canApply()) return
      responseKind.value = 'error'
      info.value = null
      error.value = e instanceof Error ? e.message : String(e)
    } finally {
      if (isLatestRefetch()) {
        loading.value = false
      }
    }
  }

  function refetch() {
    return fetchStepConfiguration()
  }

  function clearFileState() {
    persistedStepId.value = null
    draftBaseRevision = null
    localReloadPatch = undefined
    localReloadBaseline = undefined
    stepConfigPathResolved.value = null
    stepConfigRaw.value = null
    stepConfigReadError.value = null
    stepConfigParameterDescriptions.value = {}
    stepConfigParameterTypes.value = {}
    stepConfigParameterMeta.value = {}
    stepConfigDraft.value = null
    stepConfigCommittedDraft.value = null
    stepConfigBaselineSig.value = ''
    stepConfigTextDraft.value = ''
    stepConfigTextBaseline.value = ''
    stepConfigSaveError.value = null
  }

  function rawLooksValidJson(raw: string): boolean {
    try {
      JSON.parse(raw)
      return true
    } catch {
      return false
    }
  }

  function syncDraftFromRaw(): void {
    const raw = stepConfigRaw.value
    stepConfigSaveError.value = null
    initialEditorDraftPending = false
    if (raw == null || raw === '') {
      stepConfigDraft.value = null
      stepConfigCommittedDraft.value = null
      stepConfigBaselineSig.value = ''
      stepConfigTextDraft.value = ''
      stepConfigTextBaseline.value = ''
      return
    }
    if (!rawLooksValidJson(raw)) {
      stepConfigDraft.value = null
      stepConfigCommittedDraft.value = null
      stepConfigBaselineSig.value = ''
      stepConfigTextDraft.value = raw
      stepConfigTextBaseline.value = raw
      return
    }
    try {
      const parsed = JSON.parse(raw) as unknown
      const reloadPatch = localReloadPatch
      const reloadBaseline = localReloadBaseline
      localReloadPatch = undefined
      localReloadBaseline = undefined
      stepConfigDraft.value =
        reloadPatch && isRecord(parsed)
          ? { ...deepClone(parsed), ...reloadPatch }
          : deepClone(parsed)
      stepConfigCommittedDraft.value = isRecord(parsed)
        ? { ...deepClone(parsed), ...reloadBaseline }
        : null
      stepConfigBaselineSig.value = stableJsonSig(
        stepConfigCommittedDraft.value ?? parsed,
      )
      initialEditorDraftPending = !reloadPatch || !Object.keys(reloadPatch).length
      if (stepConfigEditorMounted && initialEditorDraftPending) {
        void nextTick(markStepConfigEditorInitialized)
      }
      stepConfigTextDraft.value = ''
      stepConfigTextBaseline.value = ''
    } catch {
      stepConfigDraft.value = null
      stepConfigCommittedDraft.value = null
      stepConfigBaselineSig.value = ''
    }
  }

  async function loadStepConfigFileFromInfo(
    data: Record<string, unknown>,
    _sessionId: string,
    _refetchToken: symbol,
  ) {
    if (!isRecord(data.parameters)) return
    const responseStepId =
      typeof data.stepId === 'string' ? data.stepId : currentStep.value
    const stepId =
      currentStep.value === StepEnum.FLOORPLAN ? StepEnum.FLOORPLAN : responseStepId
    stepConfigPathResolved.value = stepId ? `${stepId} parameters` : 'Step parameters'
    stepConfigRaw.value = JSON.stringify(data.parameters, null, 2)
    stepConfigReadError.value = null
  }

  watch(
    [
      currentStep,
      () => projectedStepId?.value,
      () => workspaceSession.value.sessionId,
      () => workspaceSession.value.state,
      () => workspaceSession.value.workspaceId,
    ],
    () => {
      void refetch()
    },
    { immediate: true },
  )

  let savedConfigVersion: number | undefined
  watch(
    () => resourceVersions.value['step-config'],
    (version) => {
      if (version !== savedConfigVersion) void refetch()
      savedConfigVersion = undefined
    },
  )

  /** Empty when there is no runtime payload and no loaded files (loading masks idle). */
  const isEmpty = computed(() => {
    if (responseKind.value === 'idle') return true
    if (responseKind.value === 'error' || responseKind.value === 'failed') return false
    if (stepConfigPathResolved.value || stepConfigRaw.value) return false
    if (info.value && Object.keys(info.value).length > 0) return false
    return responseKind.value === 'warning' || responseKind.value === 'success'
  })

  const stepConfigDisplay = computed(() => prettyJsonOrRaw(stepConfigRaw.value))

  /** Parsed step configuration for dashboard consumers that inspect the current JSON. */
  const stepConfigParsed = computed((): unknown | null => {
    const raw = stepConfigRaw.value
    if (raw == null || raw === '') return null
    try {
      return JSON.parse(raw) as unknown
    } catch {
      return null
    }
  })

  const stepConfigJsonInvalid = computed(() => {
    const raw = stepConfigRaw.value
    if (raw == null || raw === '') return false
    try {
      JSON.parse(raw)
      return false
    } catch {
      return true
    }
  })

  const stepConfigParameterCount = computed(() =>
    isRecord(stepConfigDraft.value) ? Object.keys(stepConfigDraft.value).length : 0,
  )

  watch(
    [() => stepConfigRaw.value, () => stepConfigReadError.value],
    () => {
      if (stepConfigReadError.value) {
        stepConfigDraft.value = null
        stepConfigCommittedDraft.value = null
        stepConfigBaselineSig.value = ''
        stepConfigTextDraft.value = ''
        stepConfigTextBaseline.value = ''
        stepConfigSaveError.value = null
        return
      }
      syncDraftFromRaw()
    },
    { immediate: true },
  )

  function markStepConfigEditorInitialized(): void {
    stepConfigEditorMounted = true
    if (!initialEditorDraftPending || stepConfigDraft.value === null) return
    stepConfigBaselineSig.value = stableJsonSig(stepConfigDraft.value)
    if (isRecord(stepConfigDraft.value)) {
      stepConfigCommittedDraft.value = deepClone(stepConfigDraft.value)
    }
    initialEditorDraftPending = false
  }

  const hasStepConfigChanges = computed(() => {
    const raw = stepConfigRaw.value
    if (raw == null || raw === '') return false
    if (stepConfigReadError.value) return false
    if (!rawLooksValidJson(raw)) {
      return stepConfigTextDraft.value !== stepConfigTextBaseline.value
    }
    if (stepConfigDraft.value === null) return false
    return stableJsonSig(stepConfigDraft.value) !== stepConfigBaselineSig.value
  })

  function notifyStepConfigSaveFailure(detail: string): void {
    showToast({
      severity: 'error',
      summary: ui('Failed to save parameters'),
      detail,
      life: 6000,
    })
  }

  function setStepConfigSaveError(detail: string): void {
    stepConfigSaveError.value = detail
    notifyStepConfigSaveFailure(detail)
  }

  function blockStepConfigSaveWhileFlowRunning(): boolean {
    if (!isMutationLocked.value) return false
    setStepConfigSaveError(FLOW_RUNNING_SAVE_BLOCKED_MESSAGE)
    return true
  }

  function editablePatch(
    draft: Record<string, unknown>,
    committed: Record<string, unknown>,
  ) {
    return Object.fromEntries(
      Object.entries(draft).filter(
        ([key, value]) =>
          Object.prototype.hasOwnProperty.call(stepConfigParameterTypes.value, key) &&
          stableJsonSig(value) !== stableJsonSig(committed[key]),
      ),
    )
  }

  const pendingChanges = computed<StagedParameterChange[]>(() => {
    const step = currentStep.value
    const stepId = persistedStepId.value
    const draft = stepConfigDraft.value
    if (!step || !stepId || !isRecord(draft)) return []
    const committed = stepConfigCommittedDraft.value ?? {}
    return Object.entries(editablePatch(draft, committed)).map(([param, after]) => ({
      step,
      stepLabel: stepTitleFor(step),
      persistedStepId: stepId,
      param,
      applies: stepConfigParameterMeta.value[param]?.applies,
      firstAffected: stepConfigParameterMeta.value[param]?.firstAffected,
      baseRevision: draftBaseRevision,
      committedValue: committed[param],
      after,
    }))
  })

  async function saveStepConfig(): Promise<boolean> {
    stepConfigSaveError.value = null
    const sessionId = workspaceLifecycle.currentSessionId.value
    const step = currentStep.value
    const runtimeStepId = persistedStepId.value
    const saveToken = Symbol('step-config-save')
    const isCurrentSave = () => activeStepConfigSave.value === saveToken
    const canApply = () =>
      workspaceLifecycle.isCurrentSession(sessionId) &&
      currentStep.value === step &&
      isCurrentSave()
    const setSavingForToken = (value: boolean) => {
      if (activeStepConfigSave.value === saveToken) {
        isSavingStepConfig.value = value
        if (!value) activeStepConfigSave.value = null
      }
    }
    if (!stepConfigPathResolved.value || !step || !runtimeStepId) {
      setStepConfigSaveError('No editable Step configuration is available')
      return false
    }
    if (blockStepConfigSaveWhileFlowRunning()) {
      return false
    }
    const rawBeforeSave = stepConfigRaw.value
    const draftBeforeSave =
      stepConfigDraft.value === null ? null : deepClone(stepConfigDraft.value)
    let mutationCommitted = false
    activeStepConfigSave.value = saveToken
    isSavingStepConfig.value = true
    try {
      if (blockStepConfigSaveWhileFlowRunning()) {
        return false
      }
      if (!rawLooksValidJson(rawBeforeSave ?? '')) {
        setStepConfigSaveError('Step configuration must be valid JSON')
        return false
      }
      if (draftBeforeSave === null) {
        setStepConfigSaveError('Nothing to save')
        return false
      }
      if (!isRecord(draftBeforeSave)) {
        setStepConfigSaveError('Step configuration must be an object')
        return false
      }
      const committed = stepConfigCommittedDraft.value ?? {}
      const parameterPatch = editablePatch(draftBeforeSave, committed)
      if (Object.keys(parameterPatch).length === 0) return true
      const { workspaceRevision: expectedWorkspaceRevision, workspaceId } =
        workspaceLifecycle.session.value
      if (typeof expectedWorkspaceRevision !== 'number') {
        setStepConfigSaveError(t('stepConfigRevisionUnavailable'))
        return false
      }
      if (draftBaseRevision !== expectedWorkspaceRevision) {
        const live = await workspaceLifecycle.runForSession(sessionId, () =>
          readWorkspaceStepConfigurationApi({
            step: runtimeStepId,
            workspaceHandle: workspaceId,
          }),
        )
        if (!canApply()) return false
        if (
          live?.status !== 'available' ||
          live.stepId !== runtimeStepId ||
          live.workspaceRevision !== expectedWorkspaceRevision ||
          workspaceLifecycle.session.value.workspaceRevision !== expectedWorkspaceRevision
        ) {
          setStepConfigSaveError(t('stepConfigRevisionUnavailable'))
          return false
        }
        const conflicts = externalParameterConflicts(
          Object.entries(parameterPatch).map(([param, after]) => ({
            param,
            after,
            committedValue: committed[param],
          })),
          Object.fromEntries(live.parameters.map(({ param, value }) => [param, value])),
        )
        if (conflicts.length) {
          setStepConfigSaveError(formatExternalConflicts(conflicts, t))
          return false
        }
      }
      if (blockStepConfigSaveWhileFlowRunning()) return false
      const parameterBatch = splitStepParameterPatch(parameterPatch)
      const stepResult = await workspaceLifecycle.runForSession(sessionId, () =>
        updateWorkspaceStepConfigurationApi({
          commandId: crypto.randomUUID(),
          expectedWorkspaceRevision,
          ...parameterBatch,
          stepId: runtimeStepId,
          workspaceHandle: workspaceId,
        }),
      )
      if (
        !canApply() ||
        !stepResult ||
        !('workspaceRevision' in stepResult) ||
        typeof stepResult.workspaceRevision !== 'number'
      )
        return false
      const nextWorkspaceRevision = stepResult.workspaceRevision
      mutationCommitted = true
      workspaceLifecycle.updateWorkspaceRevision(nextWorkspaceRevision, sessionId)
      workspaceRevision.value = nextWorkspaceRevision
      if (!canApply()) return false
      const live = await refetch()
      if (!canApply()) return false
      workspaceLifecycle.invalidate(['step-config', 'step', 'flow'], {
        reason: 'step-config-save',
        sessionId,
        step,
      })
      // This editor already read the effective values; other editors still need the invalidation.
      savedConfigVersion = resourceVersions.value['step-config']
      if (!live) {
        setStepConfigSaveError(
          error.value
            ? `Saved successfully, but refresh failed: ${error.value}`
            : t('stepConfigRefreshEffectiveFailed'),
        )
        return false
      }
      // The effective values can equal the original baseline even after a successful unset.
      syncDraftFromRaw()
      if (parameterBatch.unsetParameters?.length) {
        const restored = restoredInheritedParameters(
          live.parameters,
          parameterBatch.unsetParameters,
        )
        if (restored.length) {
          showToast({
            severity: 'info',
            summary: t('stepConfigRestoredInherited', {
              parameters: restored.join(', '),
            }),
            life: 4000,
          })
        }
      }
      return true
    } catch (e) {
      if (!canApply()) return false
      const detail = e instanceof Error ? e.message : String(e)
      setStepConfigSaveError(
        mutationCommitted ? `Saved successfully, but refresh failed: ${detail}` : detail,
      )
      return false
    } finally {
      setSavingForToken(false)
    }
  }

  function resetStepConfig(): void {
    draftBaseRevision = workspaceRevision.value
    stepConfigSaveError.value = null
    syncDraftFromRaw()
  }

  async function reloadStepConfigFiles(): Promise<void> {
    await refetch()
  }

  return {
    currentStep,
    hasFlowStep,
    loading,
    error,
    info,
    runtimeMessages,
    responseKind,
    isEmpty,
    refetch,
    stepConfigPathResolved,
    workspaceRevision,
    persistedStepId,
    stepConfigRaw,
    stepConfigDisplay,
    stepConfigParsed,
    stepConfigReadError,
    stepConfigJsonInvalid,
    stepConfigParameterCount,
    stepConfigParameterDescriptions,
    stepConfigParameterTypes,
    stepConfigParameterMeta,
    stepConfigDraft,
    stepConfigTextDraft,
    hasStepConfigChanges,
    pendingChanges,
    isSavingStepConfig,
    stepConfigSaveError,
    isMutationLocked,
    markStepConfigEditorInitialized,
    saveStepConfig,
    resetStepConfig,
    reloadStepConfigFiles,
  }
}
