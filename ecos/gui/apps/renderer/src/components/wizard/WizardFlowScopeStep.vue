<template>
  <header class="mb-7">
    <h2 class="text-2xl font-bold text-(--text-primary)">
      {{ t('flowSetup') }}
    </h2>
    <p class="mt-2 text-sm text-(--text-secondary)">
      {{ t('flowRangeDescription') }}
    </p>
    <div class="mt-4 flex flex-wrap gap-2" role="group" :aria-label="t('flowScope')">
      <button
        v-for="preset in flowPresets"
        :key="preset.id"
        type="button"
        class="cursor-pointer rounded-full border border-(--border-color) px-3 py-1.5 text-sm font-medium disabled:cursor-default disabled:opacity-50 aria-pressed:border-(--accent-color) aria-pressed:bg-(--accent-color)/10"
        :aria-pressed="flowScope === preset.id"
        :disabled="preset.id === 'quick' && !quickPrototypeAvailable"
        @click="emit('scope', preset.id)"
      >
        {{ t(preset.label) }}
      </button>
    </div>
    <WorkspaceExecutionSettings
      v-model="stepSubprocess"
      :supported="supportsWorkspaceExecution"
      :inherit="Boolean(sourceContext)"
    />
    <div class="mt-4 flex flex-wrap items-center gap-3 text-sm text-(--text-primary)">
      <label for="geometry-mode">{{ t('geometryMode') }}</label>
      <select
        id="geometry-mode"
        v-model="geometryMode"
        data-testid="geometry-mode"
        aria-describedby="geometry-mode-description"
        class="cursor-pointer rounded-lg border border-(--border-color) bg-(--bg-primary) px-2.5 py-1.5"
      >
        <option value="eager">{{ t('geometryEager') }}</option>
        <option
          v-if="supportsGeometryMode || geometryMode === 'lazy'"
          value="lazy"
          :disabled="!supportsGeometryMode"
        >
          {{ t('geometryLazy') }}
        </option>
        <option value="off">{{ t('geometryOff') }}</option>
      </select>
      <span
        id="geometry-mode-description"
        class="min-w-56 flex-1 text-(--text-secondary)"
      >
        {{ t(geometryDescription) }}
      </span>
    </div>
    <label
      class="mt-4 flex items-center gap-3 text-sm text-(--text-primary)"
      :class="geometryOff ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'"
    >
      <input
        v-model="captureReplay"
        :disabled="geometryOff"
        :aria-describedby="geometryOff ? 'geometry-mode-description' : undefined"
        type="checkbox"
        data-testid="replay-capture-toggle"
      />
      <span
        >{{ t('captureReplay') }}
        <span class="text-(--text-secondary)">{{ t('replayDescription') }}</span></span
      >
    </label>
    <label
      v-if="showClockTree"
      class="mt-4 flex items-center gap-3 text-sm text-(--text-primary)"
      :class="geometryOff ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'"
    >
      <input
        id="clock-tree-visualization"
        v-model="clockTree"
        :disabled="geometryOff"
        :aria-describedby="geometryOff ? 'geometry-mode-description' : undefined"
        type="checkbox"
      />
      {{ t('clockTree') }}
    </label>
  </header>

  <p
    v-if="steps.length === 0"
    class="rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-4 py-3 text-xs text-(--text-secondary)"
  >
    {{ t('noFlowDefinition') }}
  </p>
  <div
    v-if="flowScope === 'custom'"
    class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5"
  >
    <div
      class="mb-5 grid gap-3 rounded-lg border border-(--border-color) bg-(--bg-primary)/70 p-4 text-sm md:grid-cols-3"
    >
      <div>
        <span
          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
          >{{ t('startStep') }}</span
        >
        <select
          v-if="canChooseFlowStartStep"
          id="workspace-flow-start"
          :aria-label="t('startStep')"
          :value="flowStartStep"
          class="mt-1 w-full cursor-pointer rounded-lg border border-(--border-color) bg-(--bg-primary)/75 px-2.5 py-1.5 text-sm font-semibold text-(--text-primary) transition-colors duration-200 outline-none focus:border-(--accent-color)"
          @change="emit('start', $event)"
        >
          <option
            v-for="step in steps"
            :key="step.name"
            :value="step.name"
            :disabled="step.startDisabled"
          >
            {{ stepTitleFor(step.name) }}
          </option>
        </select>
        <p v-else class="mt-1 font-semibold text-(--text-primary)">
          {{ stepTitleFor(flowStartStep) }}
        </p>
      </div>
      <div>
        <span
          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
          >{{ t('endStep') }}</span
        >
        <select
          v-model="flowEndStep"
          :aria-label="t('endStep')"
          class="mt-1 w-full rounded-lg border border-(--border-color) bg-(--bg-primary) px-2.5 py-1.5"
        >
          <option
            v-for="(option, index) in steps"
            :key="option.name"
            :value="option.name"
            :disabled="index < flowStartIndex"
          >
            {{ stepTitleFor(option.name) }}
          </option>
        </select>
      </div>
      <div>
        <span
          class="block text-xs font-semibold tracking-wide text-(--text-secondary) uppercase"
          >{{ t('selectedSteps') }}</span
        >
        <p class="mt-1 font-semibold text-(--text-primary)">
          {{ runnableStepCount }}
        </p>
      </div>
    </div>

    <p
      v-if="sourceContext"
      class="mb-5 rounded-lg border border-(--border-color) bg-(--bg-primary)/60 px-4 py-3 text-xs text-(--text-secondary)"
    >
      {{
        t('sourceFlowRange', {
          start: stepTitleFor(sourceContext.startStep || flowStartStep),
          workspace: sourceContext.workspaceName || sourceContext.workspaceId || '—',
        })
      }}
    </p>

    <div v-if="steps.length > 0" class="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      <div v-for="(step, index) in steps" :key="step.name" class="relative">
        <div
          :data-flow-step-card="step.name"
          class="flex h-full min-h-[104px] flex-col rounded-xl border p-4 transition-colors duration-200"
          :class="[
            step.locked
              ? 'cursor-not-allowed border-(--border-color)/60 bg-(--bg-secondary)/25 opacity-45'
              : step.beforeStart
                ? 'cursor-not-allowed border-(--border-color)/60 bg-(--bg-secondary)/25 opacity-45'
                : step.runnable
                  ? 'cursor-pointer border-(--accent-color) bg-(--accent-color)/10'
                  : 'cursor-pointer border-(--border-color) bg-(--bg-primary)/65 hover:border-(--accent-color)/45',
            !step.locked && step.defaultSkipped ? 'border-dashed' : '',
          ]"
          @click="emit('boundary', step.name)"
        >
          <button
            type="button"
            class="flex w-full flex-1 cursor-pointer flex-col text-left disabled:cursor-not-allowed"
            :disabled="step.locked || step.beforeStart"
          >
            <span class="mb-3 flex items-center justify-between gap-3">
              <span class="flex min-w-0 items-center gap-2">
                <span
                  class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border text-xs font-bold"
                  :class="
                    step.runnable
                      ? 'border-(--accent-color) bg-(--accent-action) text-(--accent-text)'
                      : 'border-(--border-color) text-(--text-secondary)'
                  "
                >
                  <span>{{ index + 1 }}</span>
                </span>
                <span class="min-w-0 font-semibold break-words text-(--text-primary)">{{
                  stepTitleFor(step.name)
                }}</span>
              </span>
              <input
                type="checkbox"
                class="h-4 w-4 shrink-0 accent-(--accent-color)"
                :checked="step.runnable"
                readonly
                @click.prevent
              />
            </span>
            <span class="flex-1 text-xs leading-5 text-(--text-secondary)">{{
              step.description
            }}</span>
            <span
              v-if="step.locked"
              class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
            >
              {{ t('reuseSource') }}
            </span>
            <span
              v-else-if="step.beforeStart"
              class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
            >
              {{ t('beforeStart') }}
            </span>
            <span
              v-else-if="step.defaultSkipped"
              class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
            >
              {{ t('skippedByDefault') }}
            </span>
            <span
              v-else-if="step.skippable"
              class="mt-2 text-[11px] font-semibold text-(--text-secondary)"
            >
              {{ t('skippable') }}
            </span>
          </button>

          <div
            v-if="step.name === 'sta' && step.runnable"
            class="mt-4 border-t border-(--border-color)/70 pt-3"
            @click.stop
          >
            <label
              for="sta-max-parallel-corners"
              class="block text-xs font-semibold text-(--text-primary)"
            >
              {{ t('staMaxCorners') }}
            </label>
            <select
              v-if="staParallelCornerLimit !== null"
              id="sta-max-parallel-corners"
              v-model.number="parallelCorners"
              class="mt-2 w-full cursor-pointer rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-2 py-1.5 text-xs text-(--text-primary)"
            >
              <option v-for="count in staParallelCornerLimit" :key="count" :value="count">
                {{ count }}
              </option>
            </select>
            <input
              v-else
              id="sta-max-parallel-corners"
              v-model.number="parallelCorners"
              type="number"
              min="1"
              step="1"
              class="mt-2 w-full rounded-md border border-(--border-color) bg-(--bg-primary)/75 px-2 py-1.5 text-xs text-(--text-primary)"
            />
          </div>

          <div
            v-if="step.name === 'macroPlacement' && step.runnable"
            class="mt-4 border-t border-(--border-color)/70 pt-3"
            @click.stop
          >
            <label
              for="macro-manual-placement"
              :title="t('automaticMacroHint')"
              class="flex cursor-pointer items-center gap-2.5"
            >
              <input
                id="macro-manual-placement"
                v-model="manualMacroPlacement"
                type="checkbox"
                class="h-4 w-4 shrink-0 accent-(--accent-color)"
              />
              <span class="text-xs font-semibold text-(--text-primary)">{{
                t('manualMacro')
              }}</span>
            </label>
          </div>
        </div>
        <span
          v-if="index < steps.length - 1 && (index + 1) % 4 !== 0"
          class="flow-step-connector"
          aria-hidden="true"
        >
          <span class="flow-step-connector-line"></span>
          <span class="flow-step-connector-dot"></span>
        </span>
      </div>
    </div>
  </div>
  <section class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-4">
    <h3 class="mb-3 text-sm font-bold">{{ t('creationSummary') }}</h3>
    <dl class="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
      <template v-for="item in creationSummary" :key="item.label">
        <dt class="text-(--text-secondary)">{{ item.label }}</dt>
        <dd class="truncate font-medium" :title="item.value">
          {{ item.value || '—' }}
        </dd>
      </template>
    </dl>
    <label v-if="!isReconfiguringWorkspace" class="mt-4 flex items-center gap-2 text-sm">
      <input v-model="openStepConfiguration" type="checkbox" />
      {{ t('openStepConfiguration') }}
    </label>
    <button
      v-if="!designAndPdkReady"
      type="button"
      class="mt-3 text-sm font-semibold text-(--accent-color)"
      @click="emit('review')"
    >
      {{ t('reviewDesignAndPdk') }}
    </button>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { GeometryMode } from '@ecos-studio/shared'
import { stepTitleFor } from '@/i18n/steps'
import { isClockTreeStage } from '@/utils/workspaceGeometry'
import { useI18n } from '@/i18n'
import WorkspaceExecutionSettings from '../WorkspaceExecutionSettings.vue'
import { flowPresets, type WorkspaceFlowScope } from './wizardFlowPresets'

const { t } = useI18n()
const props = defineProps<{
  supportsGeometryMode: boolean
  flowScope: WorkspaceFlowScope
  quickPrototypeAvailable: boolean
  supportsWorkspaceExecution: boolean
  sourceContext: {
    startStep?: string
    workspaceName?: string
    workspaceId?: string
  } | null
  canChooseFlowStartStep: boolean
  flowStartStep: string
  flowStartIndex: number
  steps: readonly {
    name: string
    description: string
    startDisabled: boolean
    locked: boolean
    beforeStart: boolean
    runnable: boolean
    defaultSkipped: boolean
    skippable: boolean
  }[]
  runnableStepCount: number
  staParallelCornerLimit: number | null
  creationSummary: readonly { label: string; value: string }[]
  isReconfiguringWorkspace: boolean
  designAndPdkReady: boolean
}>()
const emit = defineEmits<{
  scope: [scope: WorkspaceFlowScope]
  start: [event: Event]
  boundary: [step: string]
  review: []
}>()

const stepSubprocess = defineModel<boolean | undefined>('stepSubprocess', {
  required: true,
})
const flowEndStep = defineModel<string>('flowEndStep', { required: true })
const geometryMode = defineModel<GeometryMode | undefined>('geometryMode', {
  required: true,
})
const geometryOff = computed(() => geometryMode.value === 'off')
const geometryDescription = computed(() => {
  if (geometryOff.value) return 'geometryOffDescription'
  if (geometryMode.value === 'lazy')
    return props.supportsGeometryMode
      ? 'geometryLazyDescription'
      : 'geometryLazyUnsupported'
  return 'geometryEagerDescription'
})
const showClockTree = computed(() =>
  props.steps.some((step) => step.runnable && isClockTreeStage(step.name)),
)
const captureReplay = defineModel<boolean | undefined>('captureReplay', {
  required: true,
})
const clockTree = defineModel<boolean | undefined>('clockTree', { required: true })
const parallelCorners = defineModel<number | undefined>('parallelCorners', {
  required: true,
})
const manualMacroPlacement = defineModel<boolean | undefined>('manualMacroPlacement', {
  required: true,
})
const openStepConfiguration = defineModel<boolean>('openStepConfiguration', {
  required: true,
})
</script>

<style scoped>
.flow-step-connector {
  pointer-events: none;
  position: absolute;
  right: -1rem;
  top: 50%;
  display: none;
  width: 1.25rem;
  height: 10px;
  transform: translateY(-50%);
  align-items: center;
  justify-content: center;
}

.flow-step-connector-line {
  width: 100%;
  height: 2px;
  border-radius: 999px;
  background: var(--accent-color);
  opacity: 0.48;
}

.flow-step-connector-dot {
  position: absolute;
  right: 0;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--accent-color);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent-color) 18%, transparent);
}

@media (min-width: 1280px) {
  .flow-step-connector {
    display: flex;
  }
}
</style>
