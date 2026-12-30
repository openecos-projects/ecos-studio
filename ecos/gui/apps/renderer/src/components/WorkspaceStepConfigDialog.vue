<template>
  <div class="workspace-step-config-dialog" :class="{ 'is-inline': inline }">
    <aside class="workspace-step-config-nav" :aria-label="t('stepConfigFlowSteps')">
      <header class="workspace-step-config-heading">
        <span>{{ t('stepConfigFlowSteps') }}</span>
        <small>{{ configurableSteps.length + 1 }}</small>
      </header>

      <label class="p-2">
        <input
          v-model="globalQuery"
          type="search"
          class="w-full rounded-md border border-(--border-color) bg-(--bg-primary) px-2 py-1.5 text-[11px] text-(--text-primary)"
          :placeholder="t('stepConfigSearchAll')"
          :aria-label="t('stepConfigSearchAll')"
        />
      </label>
      <div v-if="loading" class="workspace-step-config-state">
        <i class="ri-loader-4-line animate-spin" aria-hidden="true" />
      </div>
      <p v-if="error" class="workspace-step-config-state is-error">{{ error }}</p>
      <p
        v-if="!loading && !dbMatches && listedSteps.length === 0"
        class="workspace-step-config-state"
      >
        {{ t(globalQuery.trim() ? 'stepConfigNoMatches' : 'stepConfigNoFlowSteps') }}
      </p>
      <div v-else-if="!loading" class="workspace-step-config-list">
        <button
          v-if="dbMatches"
          type="button"
          :class="{ active: dbSelected }"
          :aria-pressed="dbSelected"
          @click="selectDb"
        >
          <i class="ri-database-2-line" aria-hidden="true" />
          <span class="workspace-step-config-step"
            ><span>{{ t('eccDbTitle') }}</span
            ><small>db_ecc.json</small></span
          >
          <span
            v-if="dbEditor?.dirty"
            class="text-(--warning-color)"
            :title="t('stepConfigDiscardChanges')"
            >●</span
          >
        </button>
        <button
          v-for="item in listedSteps"
          :key="item.step"
          type="button"
          :class="{ active: selectedStep === item.step }"
          :aria-pressed="selectedStep === item.step"
          @click="selectFromList(item.step, item.persistedStepId)"
        >
          <i :class="item.icon" aria-hidden="true" />
          <span class="workspace-step-config-step">
            <span>{{ stepTitleFor(item.label) }}</span>
            <small>
              <template v-if="item.tool">{{ item.tool }} ·</template>
              {{
                t(item.parameterCount === 1 ? 'stepConfigParam' : 'stepConfigParams', {
                  count: item.parameterCount,
                })
              }}
            </small>
          </span>
          <span
            v-if="globalQuery.trim()"
            class="rounded-full bg-(--bg-primary) px-1.5"
            :title="
              t('stepConfigMatchesStep', {
                count: filteredEntries.get(item.step)?.length ?? 0,
              })
            "
          >
            {{ filteredEntries.get(item.step)?.length }}
          </span>
          <span
            v-if="session.changesFor(item.step).length"
            class="rounded-full bg-(--bg-primary) px-1.5 font-semibold text-(--warning-color)"
            :title="
              t('stepConfigPendingStep', {
                count: session.changesFor(item.step).length ?? 0,
              })
            "
          >
            <i class="ri-circle-fill text-[6px]" aria-hidden="true" />{{
              session.changesFor(item.step).length
            }}
          </span>
        </button>
      </div>
    </aside>

    <section class="workspace-step-config-editor">
      <slot
        name="toolbar"
        :session="session"
        :locked="locked || saving || dbEditor?.saving"
      />
      <EccDbConfigPanel
        v-if="dbVisited"
        v-show="dbSelected"
        ref="dbEditor"
        :catalog="parameterCatalog"
        :disabled="locked || saving || !!catalogError"
        @saved="emit('saved', $event)"
      />
      <StepConfigPanel
        v-if="selectedStep"
        :key="selectedStep"
        :step="selectedStep"
        :tool="selectedConfig?.tool"
        :persisted-step-id="selectedConfig?.persistedStepId"
        :site-width-dbu="siteWidthDbu ?? null"
        :global-query="globalQuery"
        :global-matches="
          globalQuery.trim() ? filteredEntries.get(selectedStep) : undefined
        "
        :knob-to-param-index="knobToParamIndex"
        :requested-knob="requestedKnob"
        :staged-saving="saving"
        :staged-locked="locked"
        @save-staged="requestSave"
        @navigate-knob="navigateKnob"
      />
      <div
        v-else-if="!dbSelected && !loading && !error"
        class="workspace-step-config-empty"
        role="status"
      >
        {{
          unavailableStep
            ? t('flowNoStepParameters', {
                step: stepTitleFor(unavailableStep),
              })
            : t('flowSelectConfigStep')
        }}
      </div>
      <p
        v-if="saveError"
        role="alert"
        class="shrink-0 border-t border-(--border-color) p-2 text-xs text-(--error-color)"
      >
        {{ saveError }}
      </p>
      <div
        v-if="pendingCount"
        class="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-(--border-color) bg-(--bg-secondary) px-3 py-2"
      >
        <span class="text-xs text-(--text-primary)" role="status">
          {{ t('stepConfigPending', { count: pendingCount, steps: pending.size }) }}
        </span>
        <div class="flex gap-2">
          <button
            type="button"
            class="button button-secondary"
            :disabled="saving"
            @click="discardAll"
          >
            {{ t('stepConfigDiscardAll') }}
          </button>
          <button
            type="button"
            class="button button-primary"
            :disabled="saving || locked || dbEditor?.saving"
            @click="requestSave"
          >
            {{ t('stepConfigSaveAll', { count: pendingCount }) }}
          </button>
        </div>
      </div>
    </section>
    <DownstreamInvalidationDialog
      v-if="preview"
      :inline="inline"
      :preview="preview"
      :saving="saving"
      :disabled="locked"
      @cancel="previewOpen = false"
      @save="save"
    />
  </div>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, provide, ref, watch } from 'vue'
import { type StepEnum } from '@/api/type'
import StepConfigPanel from '@/components/StepConfigPanel.vue'
import EccDbConfigPanel from './step-config/EccDbConfigPanel.vue'
import { useBackendFlowStages } from '@/composables/useBackendFlowStages'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { useI18n } from '@/i18n'
import { useConfigurableFlowSteps } from '@/composables/useConfigurableFlowSteps'
import { configurableFlowStep } from '@/composables/stepConfigDialogState'
import DownstreamInvalidationDialog from './step-config/DownstreamInvalidationDialog.vue'
import { resolveParameterKnowledge } from './step-config/parameterKnowledge'
import { useParameterKnowledgeCopy } from './step-config/parameterKnowledgeCopy'
import { matchesParameterQuery } from './step-config/stepConfigMetadata'
import {
  createStepConfigSession,
  stepConfigSessionKey,
} from './step-config/stepConfigSession'
import { useStagedStepConfigSave } from './step-config/useStagedStepConfigSave'

const props = defineProps<{
  configKey?: string
  initialStep?: StepEnum
  initialStepRequest?: number
  inline?: boolean
}>()
const emit = defineEmits<{
  close: []
  select: [step: string]
  saved: [parameters: Map<string, unknown>]
}>()
const { t } = useI18n()
const knowledgeCopy = useParameterKnowledgeCopy()
const {
  dynamicFlowStages,
  flowProjectionAvailable,
  siteWidthDbu,
  error: flowError,
  isLoading: flowLoading,
} = useBackendFlowStages()
const { requestConfirmation } = useConfirmDialog()
const {
  configurableSteps,
  catalogLoading,
  catalogError,
  knobToParamIndex,
  parameterCatalog,
} = useConfigurableFlowSteps(dynamicFlowStages)
const loading = computed(() => flowLoading.value || catalogLoading.value)
const error = computed(() => flowError.value ?? catalogError.value)

const session = createStepConfigSession()
provide(stepConfigSessionKey, session)
const { pending } = session
const {
  clearSaveError,
  locked,
  preview,
  previewOpen,
  requestSave,
  save,
  saveError,
  saving,
} = useStagedStepConfigSave(
  session,
  dynamicFlowStages,
  flowProjectionAvailable,
  () => {
    if (!props.inline && !dbEditor.value?.dirty) emit('close')
  },
  props.inline ? (parameters) => emit('saved', parameters) : undefined,
)
const pendingCount = computed(() =>
  [...pending.value.values()].reduce((total, changes) => total + changes.length, 0),
)
const selectedStep = ref<StepEnum>()
const dbEditor = ref<InstanceType<typeof EccDbConfigPanel>>()
const dbVisited = ref(false)
const dbSelected = ref(false)
const unavailableStep = ref<StepEnum>()
const globalQuery = ref('')
const dbMatches = computed(() =>
  matchesParameterQuery(
    'ecc_db',
    globalQuery.value,
    `${t('eccDbTitle')} db_ecc.json db.thread_number LayerSettings.routing_layer_1st route.bottom_layer tech_lef_path lef_paths lib_path sdc_path db.spef_path db.vcd_path def_path verilog_path output_dir_path`,
  ),
)
watch(
  () => props.configKey,
  (key) => {
    globalQuery.value = key ?? ''
  },
  { immediate: true },
)
const requestedKnob = ref<{ id: string }>()
let discardPending = false

const filteredEntries = computed(
  () =>
    new Map(
      configurableSteps.value.map(({ step, entries }) => [
        step,
        entries.flatMap((entry) => {
          const key = entry.id
          if (!key) return []
          const card = resolveParameterKnowledge(key, knobToParamIndex.value)
          return matchesParameterQuery(
            key,
            globalQuery.value,
            entry.description,
            card,
            card && knowledgeCopy(card).mechanism,
          )
            ? [key]
            : []
        }),
      ]),
    ),
)

const listedSteps = computed(() =>
  !globalQuery.value.trim()
    ? configurableSteps.value
    : configurableSteps.value.filter(
        (item) => filteredEntries.value.get(item.step)?.length,
      ),
)
const selectedConfig = computed(() =>
  configurableSteps.value.find((item) => item.step === selectedStep.value),
)

watch(
  [configurableSteps, () => props.initialStep, () => props.initialStepRequest, loading],
  (
    [steps, initial, request, isLoading],
    [previousSteps, previousInitial, previousRequest, wasLoading],
  ) => {
    if (isLoading) return
    const requested = initial && configurableFlowStep(initial)
    const target = steps.find((item) => item.step === requested)?.step
    const newRequest =
      initial !== previousInitial || request !== previousRequest || wasLoading
    if (initial && (newRequest || unavailableStep.value)) {
      dbSelected.value = false
      if (target) selectStep(target)
      else {
        selectedStep.value = undefined
        unavailableStep.value = initial
      }
      return
    }
    if (dbSelected.value || steps.some((item) => item.step === selectedStep.value)) return
    if (initial && !target && previousSteps?.some((item) => item.step === requested)) {
      selectedStep.value = undefined
      unavailableStep.value = initial
    } else {
      selectedStep.value = target ?? steps[0]?.step
      if (!selectedStep.value && !initial) selectDb()
    }
  },
  { immediate: true },
)

watch([globalQuery, listedSteps, loading], ([query, steps, isLoading]) => {
  if (!query.trim() || isLoading) return
  if (
    dbMatches.value &&
    (dbSelected.value || !steps.some((item) => item.step === selectedStep.value))
  )
    return selectDb()
  if (steps.some((item) => item.step === selectedStep.value)) return
  const first = steps[0]
  if (first) selectStep(first.step)
})

function selectDb() {
  dbVisited.value = true
  dbSelected.value = true
  selectedStep.value = undefined
  unavailableStep.value = undefined
  requestedKnob.value = undefined
}

function selectFromList(step: StepEnum, persistedStepId?: string) {
  selectStep(step)
  emit('select', persistedStepId ?? step)
}

function selectStep(step: StepEnum) {
  dbSelected.value = false
  selectedStep.value = step
  unavailableStep.value = undefined
  requestedKnob.value = undefined
}

function navigateKnob(id: string) {
  const target = configurableSteps.value.find(({ entries }) =>
    entries.some(
      ({ id: key }) =>
        key && resolveParameterKnowledge(key, knobToParamIndex.value)?.knobId === id,
    ),
  )
  if (!target) return
  globalQuery.value = ''
  selectStep(target.step)
  requestedKnob.value = { id }
}

async function confirmDiscardChanges(): Promise<boolean> {
  if (saving.value || dbEditor.value?.saving || discardPending) return false
  if (!pendingCount.value && !dbEditor.value?.dirty) return true
  discardPending = true
  try {
    return await requestConfirmation({
      title: t('stepConfigDiscardTitle'),
      message: t('stepConfigDiscardMessage'),
      confirmLabel: t('stepConfigDiscardChanges'),
      cancelLabel: t('stepConfigKeepEditing'),
      tone: 'warn',
    })
  } finally {
    discardPending = false
  }
}

async function discardAll() {
  if ((props.inline && !saving.value) || (await confirmDiscardChanges())) {
    session.discardAll()
    clearSaveError()
  }
}

defineExpose({ confirmDiscardChanges, requestSave })
</script>

<style scoped>
.workspace-step-config-dialog.is-inline {
  height: auto;
  min-height: 400px;
}
.is-inline .workspace-step-config-editor {
  overflow: visible;
}
.is-inline .workspace-step-config-editor > :deep(.tech-card) {
  flex-shrink: 0;
}
.is-inline > :deep(section.tech-card) {
  flex: 0 1 32%;
  overflow: auto;
}

.workspace-step-config-dialog {
  display: flex;
  height: 100%;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--border-color);
}

.workspace-step-config-nav {
  display: flex;
  width: 190px;
  flex: 0 0 190px;
  flex-direction: column;
  border-right: 1px solid var(--border-color);
  background: var(--bg-secondary);
}

.workspace-step-config-nav header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  border-bottom: 1px solid var(--border-color);
  padding: 0 10px;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 700;
}

.workspace-step-config-nav > .workspace-step-config-heading,
.workspace-step-config-editor :deep(.workspace-step-config-heading) {
  height: 60px;
  min-height: 60px;
  flex: 0 0 60px;
}

.workspace-step-config-nav small {
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
}

.workspace-step-config-list {
  min-height: 0;
  overflow: auto;
  padding: 4px;
}

.workspace-step-config-list button {
  display: flex;
  width: 100%;
  min-height: 36px;
  align-items: center;
  gap: 8px;
  border: 1px solid transparent;
  border-radius: 4px;
  padding: 4px 8px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 12px;
  text-align: left;
  cursor: pointer;
}

.workspace-step-config-step {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
  gap: 1px;
}

.workspace-step-config-step span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.workspace-step-config-step small {
  overflow: hidden;
  color: var(--text-secondary);
  font-size: 10px;
  font-weight: 500;
  letter-spacing: 0.02em;
  text-overflow: ellipsis;
  text-transform: none;
  white-space: nowrap;
}

.workspace-step-config-list button:hover {
  background: var(--bg-primary);
  color: var(--text-primary);
}

.workspace-step-config-list button.active {
  border-color: color-mix(in srgb, var(--accent-color) 40%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-primary));
  color: var(--text-primary);
}

.workspace-step-config-list i {
  width: 16px;
  flex: 0 0 16px;
  color: var(--accent-color);
  text-align: center;
}

.workspace-step-config-state,
.workspace-step-config-empty {
  margin: 0;
  padding: 16px;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.workspace-step-config-state.is-error {
  color: var(--danger-color);
}

.workspace-step-config-editor {
  display: flex;
  min-width: 0;
  flex: 1;
  flex-direction: column;
}

.workspace-step-config-empty {
  display: flex;
  height: 100%;
  align-items: center;
  justify-content: center;
}
</style>
