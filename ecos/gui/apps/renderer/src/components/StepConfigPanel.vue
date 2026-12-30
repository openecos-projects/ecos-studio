<template>
  <div class="step-config-root flex h-full min-h-0 w-full min-w-0 flex-col">
    <div
      class="workspace-step-config-heading shrink-0 border-b border-(--border-color) bg-(--bg-primary) px-3 py-2"
    >
      <h2 class="truncate text-[12px] font-bold text-(--text-primary)">
        {{ stepHeading }}
      </h2>
      <p class="mt-0.5 text-[10px] tracking-wider text-(--text-secondary) uppercase">
        {{ t('stepConfigPanelStepConfiguration') }}
        <span v-if="stepConfigParameterCount" class="ml-2 normal-case">
          ·
          {{
            t(
              stepConfigParameterCount === 1
                ? 'stepConfigParameterSingle'
                : 'stepConfigParameterPlural',
              { count: stepConfigParameterCount },
            )
          }}
        </span>
      </p>
    </div>

    <StepConfigFilterBar
      v-if="!loading && !error && hasFlowStep && parameterKeys.length"
      v-model:query="query"
      v-model:mode="mode"
      :counts="filterCounts"
    />

    <div class="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <!-- Not a flow step -->
      <div
        v-if="!hasFlowStep"
        class="sc-scroll flex flex-col items-center justify-center px-2 py-12 text-center"
      >
        <i class="ri-route-line mb-3 text-4xl text-(--text-secondary) opacity-40"></i>
        <p class="text-[12px] leading-relaxed text-(--text-secondary)">
          {{ t('stepConfigPanelOpenAFlowStepEGFloorplan') }}
        </p>
      </div>

      <!-- Loading -->
      <div v-else-if="loading" class="flex flex-col items-center justify-center py-20">
        <i class="ri-loader-4-line spin text-3xl text-(--accent-color)"></i>
        <p class="mt-3 text-[11px] text-(--text-secondary)">
          {{ t('stepConfigPanelLoadingConfiguration') }}
        </p>
      </div>

      <!-- Runtime error -->
      <div
        v-else-if="error"
        class="m-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3"
      >
        <div class="flex items-start gap-2">
          <i
            class="ri-error-warning-line mt-0.5 shrink-0 text-lg text-(--error-color)"
          ></i>
          <p class="text-[12px] leading-relaxed break-words text-(--error-color)">
            {{ error }}
          </p>
        </div>
        <button
          type="button"
          class="mt-3 cursor-pointer text-[11px] text-(--accent-color) hover:underline"
          @click="refetch"
        >
          {{ t('retry') }}
        </button>
      </div>

      <!-- Empty -->
      <div
        v-else-if="isEmpty"
        class="flex flex-col items-center justify-center px-2 py-12 text-center"
      >
        <i
          class="ri-file-settings-line mb-3 text-4xl text-(--text-secondary) opacity-40"
        ></i>
        <p class="text-[12px] leading-relaxed text-(--text-secondary)">
          {{ t('stepConfigPanelNA') }}
        </p>
        <p
          v-if="runtimeMessages.length"
          class="mt-2 text-[10px] break-words text-(--text-secondary) opacity-80"
        >
          {{ runtimeMessages.join(' ') }}
        </p>
      </div>

      <!-- Main content -->
      <template v-else>
        <div
          v-if="stepConfigReadError"
          class="mx-3 mt-3 shrink-0 rounded-lg border border-amber-500/35 bg-amber-500/10 p-3"
        >
          <div class="flex items-start gap-2">
            <i
              class="ri-folder-warning-line mt-0.5 shrink-0 text-lg text-(--warning-color)"
            ></i>
            <p class="text-[11px] leading-relaxed break-words text-(--warning-color)">
              {{ stepConfigReadError }}
            </p>
          </div>
        </div>

        <div
          v-if="stepConfigSaveError"
          class="mx-3 mt-3 shrink-0 rounded-lg border border-red-500/40 bg-red-500/10 p-3"
        >
          <div class="flex items-start gap-2">
            <i
              class="ri-error-warning-line mt-0.5 shrink-0 text-lg text-(--error-color)"
            ></i>
            <p class="text-[11px] leading-relaxed break-words text-(--error-color)">
              {{ stepConfigSaveError }}
            </p>
          </div>
        </div>

        <!-- Resolved path + editor -->
        <template v-if="stepConfigPathResolved && !stepConfigReadError">
          <div class="sc-compare min-h-0 flex-1">
            <div
              class="sc-compare-col sc-compare-col--current sc-editor-body min-h-0 flex-1"
            >
              <header class="topbar">
                <div class="topbar-left">
                  <i class="ri-file-settings-line"></i>
                  <span class="title">{{ stepConfigFileLabel }}</span>
                  <span v-if="hasStepConfigChanges" class="unsaved-indicator">*</span>
                  <span class="divider">/</span>
                  <span class="subtitle">{{ t('stepConfigPanelCurrentWorkspace') }}</span>
                  <i
                    v-if="stepConfigSaveError"
                    class="ri-error-warning-line shrink-0 cursor-help text-(--error-color)"
                    :title="stepConfigSaveError"
                  ></i>
                </div>
                <div class="topbar-right">
                  <button
                    type="button"
                    class="btn-text"
                    :disabled="loading || saving"
                    @click="onReloadAll"
                  >
                    <i class="ri-refresh-line"></i>
                    {{ t('stepConfigPanelReload') }}
                  </button>
                  <button
                    type="button"
                    class="btn-text"
                    :disabled="
                      !hasStepConfigChanges ||
                      saving ||
                      loading ||
                      !!stepConfigReadError ||
                      isMutationLocked
                    "
                    @click="onReset"
                  >
                    <i class="ri-arrow-go-back-line"></i>
                    {{ t('stepConfigPanelReset') }}
                  </button>
                  <button
                    type="button"
                    class="btn-primary"
                    :disabled="
                      !hasStepConfigChanges ||
                      saving ||
                      !!stepConfigReadError ||
                      isMutationLocked
                    "
                    @click="onSaveStepConfig"
                  >
                    <i :class="saving ? 'ri-loader-4-line spin' : 'ri-save-line'"></i>
                    {{ saving ? t('stepConfigPanelSaving') : t('save') }}
                  </button>
                </div>
              </header>

              <div class="sc-scroll custom-scrollbar">
                <MacroLocationFilePanel
                  v-if="currentStep === StepEnum.FLOORPLAN"
                  :disabled="isMutationLocked || saving"
                />

                <template v-if="hasStepFileBody">
                  <div v-if="stepConfigJsonInvalid" class="card mb-3">
                    <div class="card-head">
                      <i class="ri-alert-line c-orange"></i>
                      <span>{{ t('stepConfigPanelRawTextInvalidJSON') }}</span>
                    </div>
                    <div class="card-body">
                      <p class="mb-2 text-[11px] text-(--text-secondary)">
                        {{ t('stepConfigPanelEditAndSaveStructuredEditingReturnsAfter') }}
                      </p>
                      <Textarea
                        v-model="stepConfigTextDraft"
                        auto-resize
                        rows="14"
                        class="w-full font-mono text-[11px]"
                      />
                    </div>
                  </div>

                  <template v-else>
                    <p
                      v-if="parameterKeys.length && !visibleKeys.size"
                      class="px-3 py-4 text-xs text-(--text-secondary)"
                      role="status"
                    >
                      {{ t('stepConfigNoMatches') }}
                    </p>
                    <StepConfigDynamicView
                      v-if="currentStep"
                      v-model="draft"
                      :readonly="isMutationLocked || saving"
                      :parameter-meta="stepConfigParameterMeta"
                      :site-width-dbu="siteWidthDbu ?? null"
                      :knob-to-param-index="knobToParamIndex"
                      :visible-keys="visibleKeys"
                      :highlighted-key="highlightedKey"
                      @navigate-knob="navigateKnob"
                      :step="currentStep"
                      :parameter-descriptions="stepConfigParameterDescriptions"
                      :parameter-types="stepConfigParameterTypes"
                      @initialized="markStepConfigEditorInitialized"
                    />
                  </template>
                </template>

                <p v-else class="px-1 text-[11px] text-(--text-secondary) italic">
                  {{ t('stepConfigPanelEmptyFile') }}
                </p>
              </div>
            </div>
          </div>
        </template>
      </template>
    </div>
    <DownstreamInvalidationDialog
      v-if="invalidationPreview"
      :preview="invalidationPreview"
      :saving="saving"
      :disabled="isMutationLocked"
      @cancel="invalidationPreview = null"
      @save="saveStandalone"
    />
  </div>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, inject, ref, toRef, watch } from 'vue'
import { useI18n } from '@/i18n'
import Textarea from 'primevue/textarea'
import { formatStepToolName, StepEnum, type StepEnum as Step } from '@/api/type'
import { useStepConfigInfo } from '@/composables/useStepConfigInfo'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useChipViewerBridge } from '@/composables/useChipViewerBridge'
import { useFlowRunner } from '@/composables/useFlowRunner'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import StepConfigDynamicView from '@/components/step-config/StepConfigDynamicView.vue'
import MacroLocationFilePanel from '@/components/step-config/MacroLocationFilePanel.vue'

import DownstreamInvalidationDialog from './step-config/DownstreamInvalidationDialog.vue'
import {
  computeDownstreamInvalidation,
  needsInvalidationConfirmation,
  type DownstreamInvalidation,
} from './step-config/stepInvalidationPreview'
import { hasChipViewerEdits } from './step-config/useStagedStepConfigSave'
import StepConfigFilterBar from './step-config/StepConfigFilterBar.vue'
import { resolveParameterKnowledge } from './step-config/parameterKnowledge'
import { useParameterKnowledgeCopy } from './step-config/parameterKnowledgeCopy'
import {
  filterStepParameters,
  type StepConfigFilterMode,
} from './step-config/stepConfigMetadata'
import { stepConfigSessionKey } from './step-config/stepConfigSession'

const props = defineProps<{
  step?: Step
  persistedStepId?: string
  siteWidthDbu?: number | null
  tool?: string
  globalQuery?: string
  globalMatches?: string[]
  knobToParamIndex?: Record<string, string>
  requestedKnob?: { id: string }
  stagedSaving?: boolean
  stagedLocked?: boolean
}>()
const emit = defineEmits<{ saveStaged: []; navigateKnob: [knobId: string] }>()
const session = inject(stepConfigSessionKey, undefined)
const { t } = useI18n()
const knowledgeCopy = useParameterKnowledgeCopy()
const lifecycle = useWorkspaceLifecycle()
const flow = session ? undefined : useBackendFlowStages()
const runner = session ? undefined : useFlowRunner()
const viewer = session
  ? undefined
  : useChipViewerBridge(() => lifecycle.session.value.projectRoot)
const invalidationPreview = ref<DownstreamInvalidation | null>(null)

const {
  currentStep,
  hasFlowStep,
  loading,
  error,
  runtimeMessages,
  isEmpty,
  refetch,
  stepConfigPathResolved,
  stepConfigDisplay,
  stepConfigReadError,
  stepConfigJsonInvalid,
  stepConfigParameterCount,
  stepConfigParameterDescriptions,
  stepConfigParameterTypes,
  stepConfigParameterMeta: loadedMetadata,
  stepConfigDraft,
  stepConfigTextDraft,
  hasStepConfigChanges: hasLocalChanges,
  pendingChanges,
  isSavingStepConfig,
  stepConfigSaveError: parameterSaveError,
  isMutationLocked: flowLocked,
  markStepConfigEditorInitialized,
  saveStepConfig,
  resetStepConfig,
  reloadStepConfigFiles,
} = useStepConfigInfo(toRef(props, 'step'), session, toRef(props, 'persistedStepId'))

const isMutationLocked = computed(() => flowLocked.value || props.stagedLocked)
const rerunError = ref('')
const stepConfigSaveError = computed(() => parameterSaveError.value || rerunError.value)
const stepConfigParameterMeta = computed(
  () =>
    (currentStep.value && session?.metadataFor(currentStep.value)) ??
    loadedMetadata.value,
)
watch([lifecycle.currentSessionId, currentStep], () => {
  invalidationPreview.value = null
  rerunError.value = ''
})

const draft = computed({
  get: () =>
    (currentStep.value && session?.draftFor(currentStep.value)) ?? stepConfigDraft.value,
  set: (value: unknown) => {
    if (
      session &&
      currentStep.value &&
      value &&
      typeof value === 'object' &&
      !Array.isArray(value)
    ) {
      session.updateDraft(currentStep.value, value as Record<string, unknown>)
    } else {
      stepConfigDraft.value = value
    }
  },
})
const hasStepConfigChanges = computed(() =>
  session && currentStep.value
    ? session.changesFor(currentStep.value).length > 0
    : hasLocalChanges.value,
)
const saving = computed(() => props.stagedSaving || isSavingStepConfig.value)
const mode = ref<StepConfigFilterMode>('all')
const searchText = ref('')
const linkedKnob = ref<string>()
const query = computed({
  get: () => linkedKnob.value ?? searchText.value,
  set: (value: string) => {
    linkedKnob.value = undefined
    searchText.value = value
  },
})
const values = computed(() =>
  draft.value && typeof draft.value === 'object' && !Array.isArray(draft.value)
    ? (draft.value as Record<string, unknown>)
    : {},
)
const parameterKeys = computed(() => Object.keys(values.value))
const knowledge = (key: string) => resolveParameterKnowledge(key, props.knobToParamIndex)
const highlightedKey = computed(() =>
  linkedKnob.value
    ? parameterKeys.value.find((key) => knowledge(key)?.knobId === linkedKnob.value)
    : undefined,
)
const matches = computed(() => {
  const globalMatches = props.globalMatches ? new Set(props.globalMatches) : null
  return parameterKeys.value.filter(
    (key) =>
      (!globalMatches || globalMatches.has(key)) &&
      (!highlightedKey.value || key === highlightedKey.value),
  )
})

function filtered(filterMode: StepConfigFilterMode) {
  return filterStepParameters(matches.value, {
    mode: filterMode,
    query:
      searchText.value || (props.globalMatches === undefined ? props.globalQuery : ''),
    values: values.value,
    metadata: stepConfigParameterMeta.value,
    descriptions: stepConfigParameterDescriptions.value,
    knowledge,
    localizedMechanism: (card) => knowledgeCopy(card).mechanism,
  })
}

const filterCounts = computed(() => ({
  all: filtered('all').length,
  essential: filtered('essential').length,
  modified: filtered('modified').length,
}))
const visibleKeys = computed(() => new Set(filtered(mode.value)))

watch(
  () => props.globalQuery,
  () => {
    query.value = ''
    linkedKnob.value = undefined
    mode.value = 'all'
  },
)
watch(
  () => props.requestedKnob,
  (target) => {
    query.value = ''
    mode.value = 'all'
    linkedKnob.value = target?.id
  },
  { immediate: true, flush: 'post' },
)

function navigateKnob(knobId: string) {
  if (session) {
    emit('navigateKnob', knobId)
    return
  }
  query.value = ''
  mode.value = 'all'
  linkedKnob.value = knobId
}

function onReset() {
  if (session && currentStep.value) session.discard(currentStep.value)
  else resetStepConfig()
}

const stepTitle = computed(() => {
  const s = currentStep.value
  if (!s) return t('stepConfigPanelStep')
  return stepTitleFor(s)
})

const stepHeading = computed(() => {
  const tool = formatStepToolName(props.tool)
  return tool ? `${stepTitle.value} · ${tool}` : stepTitle.value
})

const hasStepFileBody = computed(() => (stepConfigDisplay.value?.trim() ?? '').length > 0)

const stepConfigFileLabel = computed(() => {
  const p = stepConfigPathResolved.value
  if (!p) return t('stepConfigPanelConfigFile')
  return fileBasename(p)
})

function fileBasename(absPath: string): string {
  const n = absPath.replace(/\\/g, '/')
  const i = n.lastIndexOf('/')
  return i >= 0 ? n.slice(i + 1) : n
}

async function onSaveStepConfig(): Promise<void> {
  if (session) {
    emit('saveStaged')
    return
  }
  rerunError.value = ''
  const stages = flow?.dynamicFlowStages.value ?? []
  const impact = computeDownstreamInvalidation(pendingChanges.value, stages, {
    flowProjectionAvailable: flow?.flowProjectionAvailable?.value ?? stages.length > 0,
  })
  if (needsInvalidationConfirmation(impact)) {
    invalidationPreview.value = impact
    return
  }
  await saveStepConfig()
}

async function saveStandalone(rerun: boolean): Promise<void> {
  const impact = invalidationPreview.value
  if (!impact || saving.value || isMutationLocked.value) return
  invalidationPreview.value = null
  const sessionId = lifecycle.currentSessionId.value
  const step = currentStep.value
  const isCurrent = () =>
    lifecycle.isCurrentSession(sessionId) && currentStep.value === step
  if (!(await saveStepConfig()) || !rerun || !impact.earliestStepId || !viewer || !runner)
    return

  try {
    await viewer.whenHydrated()
    if (!isCurrent()) return
    if (isMutationLocked.value) throw new Error(t('stepConfigSaveUnavailable'))
    if (hasChipViewerEdits(viewer)) throw new Error(t('chipViewerProtectEdits'))
    if (impact.startsWithFirstStep) await runner.runAllFlow({ rerun: true })
    else
      await runner.runFlow({
        step: impact.earliestStepId,
        rerun: true,
        resetDependents: true,
      })
  } catch (cause) {
    if (isCurrent()) {
      rerunError.value = t('stepConfigSavedRerunFailed', {
        detail: cause instanceof Error ? cause.message : String(cause),
      })
    }
  }
}

/** Reload the current workspace configuration. */
async function onReloadAll(): Promise<void> {
  await reloadStepConfigFiles()
}

defineExpose({
  hasUnsavedChanges: hasStepConfigChanges,
})
</script>

<style src="./step-config/stepConfigEditor.css"></style>
