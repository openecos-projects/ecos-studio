<template>
  <div class="flow-log-tools">
    <div class="flow-log-filters" role="group" :aria-label="t('flowLogFilters')">
      <template v-if="!hideSeverity">
        <button
          v-for="pill in pills"
          :key="pill.severity"
          type="button"
          :aria-pressed="filter.severity === pill.severity"
          @click="filter = { ...filter, severity: pill.severity }"
        >
          {{ pill.label }}
        </button>
      </template>
      <input
        type="search"
        :aria-label="t('flowLogSearch')"
        :placeholder="t('flowLogSearch')"
        :value="filter.query"
        :aria-invalid="result.invalidRegex"
        @input="filter = { ...filter, query: ($event.target as HTMLInputElement).value }"
      />
      <button
        type="button"
        :aria-label="t('flowLogRegex')"
        :aria-pressed="filter.regex"
        @click="filter = { ...filter, regex: !filter.regex }"
      >
        .*
      </button>
      <button
        type="button"
        :disabled="result.stats.firstErrorLine === null"
        @click="$emit('jump')"
      >
        {{ t('flowLogJumpError') }}
      </button>
      <button
        v-if="result.stats.errorCount > 0 && !hints.length"
        type="button"
        class="flow-log-ask-agent"
        @click="diagnose()"
      >
        <i class="ri-sparkling-2-line" aria-hidden="true" />
        {{ t('askCopilotDiagnose') }}
      </button>
      <label
        ><input
          type="checkbox"
          :checked="filter.collapseDividers"
          @change="filter = { ...filter, collapseDividers: !filter.collapseDividers }"
        />
        {{ t('flowLogCollapseDividers') }}</label
      >
    </div>
    <p v-if="result.invalidRegex" class="flow-log-regex-error" role="status">
      {{ t(regexErrorLabels[result.regexError ?? 'syntax']) }}
    </p>
    <aside
      v-if="hints.length"
      class="flow-log-diagnostics"
      :aria-label="t('flowDiagnostics')"
    >
      <div v-for="hint in hints" :key="hint.id" :data-severity="hint.severity">
        <span
          ><strong>{{ t(hint.titleKey) }}</strong> {{ t(hint.detailKey) }}</span
        >
        <button type="button" @click="openStepConfigDialog(hint.targetStep)">
          {{ t('flowDiagnosticOpen', { step: t(hint.stepLabelKey) }) }}
        </button>
        <button type="button" class="flow-log-ask-agent" @click="diagnose(hint)">
          <i class="ri-sparkling-2-line" aria-hidden="true" />
          {{ t('askCopilot') }}
        </button>
        <button
          type="button"
          :aria-label="t('flowDiagnosticDismiss', { title: t(hint.titleKey) })"
          @click="$emit('dismiss', hint.id)"
        >
          <i class="ri-close-line" aria-hidden="true" />
        </button>
      </div>
    </aside>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n, type MessageKey } from '@/i18n'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { openStepConfigDialog } from '@/composables/stepConfigDialogState'
import type { SafeRegexError } from './safeRegex'
import type { FlowDiagnostic } from './flowDiagnostics'
import type { filterFlowLog, FlowLogFilter, FlowLogSeverity } from './flowLogFilter'

const props = defineProps<{
  result: ReturnType<typeof filterFlowLog>
  hideSeverity?: boolean
  hints: FlowDiagnostic[]
  step: string
  excerpt: string
  workspacePath?: string
}>()
const filter = defineModel<FlowLogFilter>({ required: true })
const emit = defineEmits<{ jump: []; dismiss: [id: string]; diagnose: [] }>()
const { t } = useI18n()
const { askCopilot } = useAskCopilot()

function diagnose(hint?: FlowDiagnostic) {
  const title = hint ? t(hint.titleKey) : t('askCopilotDiagnose')
  const prompt = [
    t('askCopilotFlowPrompt'),
    t('askCopilotFlowDetails', {
      step: props.step,
      count: props.result.stats.errorCount,
    }),
    hint && `${title} — ${t(hint.detailKey)}`,
    props.excerpt,
  ]
    .filter(Boolean)
    .join('\n\n')
  askCopilot({ title, step: props.step, prompt, workspacePath: props.workspacePath })
  emit('diagnose')
}

const regexErrorLabels: Record<SafeRegexError, MessageKey> = {
  syntax: 'flowLogInvalidRegex',
  unsupported: 'flowLogUnsupportedRegex',
  length: 'flowLogRegexTooLong',
  complexity: 'flowLogRegexTooComplex',
}
const pills = computed<Array<{ severity: FlowLogSeverity; label: string }>>(() => [
  { severity: 'all', label: t('flowLogAll') },
  {
    severity: 'errors',
    label: t('flowLogErrors', { count: props.result.stats.errorCount }),
  },
  {
    severity: 'warnings',
    label: t('flowLogWarnings', { count: props.result.stats.warningCount }),
  },
])
</script>

<style scoped>
.flow-log-tools {
  flex: 0 0 auto;
  font-size: 11px;
  min-width: 0;
  max-height: 48%;
  overflow: auto;
  border-bottom: 1px solid var(--border-color);
}
.flow-log-filters,
.flow-log-diagnostics > div {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  padding: 4px 8px;
}
.flow-log-filters input[type='search'] {
  min-width: 90px;
  width: 132px;
}
button,
input[type='search'] {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  padding: 2px 5px;
}
button:not(:disabled) {
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
}
button[aria-pressed='true'] {
  border-color: var(--accent-color);
  color: var(--accent-color);
}
label {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}
.flow-log-regex-error {
  color: var(--danger-color);
  margin: 0;
  padding: 4px 8px;
}
.flow-log-diagnostics > div {
  border-inline-start: 3px solid var(--warn-color);
  background: var(--warn-bg);
  color: var(--text-primary);
}
.flow-log-diagnostics > div[data-severity='error'] {
  border-color: var(--danger-color);
  background: var(--danger-bg);
}
.flow-log-diagnostics span {
  flex: 1 1 200px;
}
</style>
