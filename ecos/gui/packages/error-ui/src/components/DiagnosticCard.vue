<script setup lang="ts">
import { computed, ref } from 'vue'
import type {
  Audience,
  DiagnosticAction,
  DiagnosticRecord,
  ErrorCoreInstance,
} from '@ecos/error-core'
import { createErrorCore } from '@ecos/error-core'
import type { ActionHandlerRegistry, EvidenceRendererMap } from '../registries.js'
import EvidenceList from './EvidenceList.vue'

const props = withDefaults(
  defineProps<{
    record: DiagnosticRecord
    audience?: Audience
    errorCore?: ErrorCoreInstance
    evidenceRenderers?: EvidenceRendererMap
    actionHandlers?: ActionHandlerRegistry
  }>(),
  {
    audience: 'web_user',
  },
)

const emit = defineEmits<{
  (event: 'action-executed', payload: { actionId: string }): void
  (event: 'action-rejected', payload: { actionId: string; reason: string }): void
}>()

const defaultCore = createErrorCore({ slices: [] })
const lastActionError = ref<string | null>(null)

const display = computed(() => {
  const core = props.errorCore ?? defaultCore
  return core.resolveDisplayModel(props.record, props.audience)
})

const factEntries = computed(() => Object.entries(display.value.facts))

async function onActionClick(action: DiagnosticAction): Promise<void> {
  lastActionError.value = null
  if (!props.actionHandlers) {
    lastActionError.value = `Action '${action.id}' is not enabled in this view.`
    emit('action-rejected', { actionId: action.id, reason: 'no_registry' })
    return
  }
  const result = await props.actionHandlers.invoke(action, props.record)
  if (result.executed) {
    emit('action-executed', { actionId: action.id })
  } else {
    lastActionError.value = `Action '${action.id}' rejected (${result.reason ?? 'unauthorized'}).`
    emit('action-rejected', {
      actionId: action.id,
      reason: result.reason ?? 'unauthorized',
    })
  }
}
</script>

<template>
  <section
    class="ecos-diagnostic-card"
    :data-category="display.category"
    :data-severity="display.severity"
    data-testid="ecos-diagnostic-card"
  >
    <div
      v-if="display.userNoticeBanner"
      class="ecos-diagnostic-card__banner"
      role="alert"
      data-testid="tool-defect-banner"
    >
      {{ display.userNoticeBanner }}
    </div>

    <header class="ecos-diagnostic-card__header">
      <span class="ecos-diagnostic-card__code" data-testid="diagnostic-code">{{
        display.code
      }}</span>
      <span class="ecos-diagnostic-card__tool">{{ display.toolLabel }}</span>
      <span
        v-if="display.ruleMaturity === 'experimental'"
        class="ecos-diagnostic-card__badge"
        data-testid="experimental-badge"
      >
        experimental
      </span>
      <span
        v-if="!display.isKnownCode"
        class="ecos-diagnostic-card__badge"
        data-testid="unknown-code-badge"
      >
        unregistered
      </span>
    </header>

    <p class="ecos-diagnostic-card__summary" data-testid="diagnostic-summary">
      {{ display.summary }}
    </p>

    <div class="ecos-diagnostic-card__meta">
      <span data-testid="diagnostic-occurrence">{{ display.occurrenceId }}</span>
      <span data-testid="diagnostic-fingerprint">{{ display.fingerprint }}</span>
      <span
        >{{ display.outcome.execution }} / {{ display.outcome.domain }} / gate={{
          display.outcome.gate
        }}</span
      >
    </div>

    <dl
      v-if="factEntries.length > 0"
      class="ecos-diagnostic-card__facts"
      data-testid="diagnostic-facts"
    >
      <template v-for="[key, value] in factEntries" :key="key">
        <dt>{{ key }}</dt>
        <dd>{{ value }}</dd>
      </template>
    </dl>

    <EvidenceList
      v-if="display.evidence.length > 0"
      :evidence="display.evidence"
      :renderers="evidenceRenderers"
    />

    <div
      v-if="display.actions.length > 0"
      class="ecos-diagnostic-card__actions"
      data-testid="diagnostic-actions"
    >
      <button
        v-for="action in display.actions"
        :key="action.id"
        type="button"
        class="ecos-diagnostic-card__action-btn"
        :disabled="!actionHandlers || !actionHandlers.has(action.id)"
        :data-testid="`action-btn-${action.id}`"
        @click="onActionClick(action)"
      >
        {{ action.label_fallback }}
      </button>
    </div>

    <p v-if="lastActionError" class="ecos-diagnostic-card__action-error" role="status">
      {{ lastActionError }}
    </p>
  </section>
</template>
