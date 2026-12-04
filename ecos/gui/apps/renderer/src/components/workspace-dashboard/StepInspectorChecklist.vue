<template>
  <div class="inspector-checklist">
    <div v-if="blocked" class="gate" role="status">
      <div class="gate-copy">
        <strong
          ><i class="ri-shield-cross-line" aria-hidden="true" /> Blocking gate</strong
        >
        <p>
          Resolve the blocking findings or step failure below, then retry this step or
          resume the flow from here.
        </p>
      </div>
      <div class="check-actions">
        <button
          type="button"
          class="btn-primary"
          :disabled="runDisabled"
          @click="emit('retry')"
        >
          Retry step
        </button>
        <button type="button" :disabled="runDisabled" @click="emit('resume')">
          Resume from here
        </button>
      </div>
    </div>

    <div
      v-if="findings.length > 1"
      class="filter-bar"
      role="group"
      aria-label="Filter checklist findings"
    >
      <button
        type="button"
        class="filter-pill"
        :class="{ 'is-active': filter === 'all' }"
        @click="filter = 'all'"
      >
        All <span>{{ findings.length }}</span>
      </button>
      <button
        v-if="counts.blocking"
        type="button"
        class="filter-pill is-blocking"
        :class="{ 'is-active': filter === 'blocking' }"
        @click="filter = 'blocking'"
      >
        Blocking <span>{{ counts.blocking }}</span>
      </button>
      <button
        v-if="counts.advisory"
        type="button"
        class="filter-pill is-advisory"
        :class="{ 'is-active': filter === 'advisory' }"
        @click="filter = 'advisory'"
      >
        Advisory <span>{{ counts.advisory }}</span>
      </button>
      <button
        v-if="counts.passed"
        type="button"
        class="filter-pill is-passed"
        :class="{ 'is-active': filter === 'passed' }"
        @click="filter = 'passed'"
      >
        Passed <span>{{ counts.passed }}</span>
      </button>
    </div>

    <p v-if="!findings.length" class="empty-note">
      No checklist findings are available for this step.
    </p>
    <p v-else-if="!filteredFindings.length" class="empty-note">
      No findings match the selected filter.
    </p>

    <article
      v-for="finding in filteredFindings"
      :key="finding.id"
      class="finding-card"
      :class="findingToneClass(finding)"
    >
      <header class="finding-header">
        <div class="finding-title-group">
          <i :class="findingIcon(finding)" aria-hidden="true" />
          <strong>{{ finding.title }}</strong>
        </div>
        <span class="finding-badge" :class="findingToneClass(finding)">{{
          findingBadgeLabel(finding)
        }}</span>
      </header>

      <p v-if="finding.summary" class="finding-summary">{{ finding.summary }}</p>
      <p v-if="finding.reconciled" class="finding-reconciled">
        Reconciled to Pass after the committed flow reached
        {{ finding.reconciled.committedFlowState }} (previously
        {{ finding.reconciled.previousState }}).
      </p>

      <div class="finding-controls">
        <button
          type="button"
          class="evidence-toggle"
          :aria-expanded="expandedFindingId === finding.id"
          @click="void toggleFinding(finding.id)"
        >
          <i
            :class="
              expandedFindingId === finding.id
                ? 'ri-arrow-down-s-line'
                : 'ri-arrow-right-s-line'
            "
            aria-hidden="true"
          />
          {{ expandedFindingId === finding.id ? 'Hide evidence' : 'View evidence' }}
        </button>
      </div>

      <section
        v-if="expandedFindingId === finding.id"
        class="evidence-panel"
        aria-label="Finding evidence"
      >
        <template v-if="evidenceText(finding.id) !== undefined">
          <div class="evidence-toolbar">
            <div
              class="evidence-mode-group"
              role="group"
              aria-label="Evidence display mode"
            >
              <button
                type="button"
                class="evidence-mode-btn"
                :class="{ 'is-active': !rawJsonVisible[finding.id] }"
                @click="rawJsonVisible[finding.id] = false"
              >
                Formatted
              </button>
              <button
                type="button"
                class="evidence-mode-btn"
                :class="{ 'is-active': Boolean(rawJsonVisible[finding.id]) }"
                @click="rawJsonVisible[finding.id] = true"
              >
                Raw JSON
              </button>
            </div>
            <button
              type="button"
              class="evidence-copy-btn"
              @click="void copyEvidence(finding.id)"
            >
              <i
                :class="
                  copiedFindingId === finding.id ? 'ri-check-line' : 'ri-file-copy-line'
                "
                aria-hidden="true"
              />
              {{ copiedFindingId === finding.id ? 'Copied' : 'Copy JSON' }}
            </button>
          </div>

          <pre
            v-if="rawJsonVisible[finding.id] || !formattedEvidence(finding.id)"
            class="evidence-raw"
            >{{ evidenceText(finding.id) }}</pre
          >

          <div v-else class="evidence-structured">
            <div
              v-if="
                formattedEvidence(finding.id)!.sourcePath ||
                formattedEvidence(finding.id)!.meta.length
              "
              class="evidence-meta-row"
            >
              <button
                v-if="
                  formattedEvidence(finding.id)!.sourcePath &&
                  formattedEvidence(finding.id)!.sourceNavigable
                "
                type="button"
                class="evidence-source is-navigable"
                :title="`Open ${formattedEvidence(finding.id)!.sourcePath}`"
                @click="
                  emit('open-evidence-path', formattedEvidence(finding.id)!.sourcePath!)
                "
              >
                <i class="ri-file-code-line" aria-hidden="true" />
                <span>{{ formattedEvidence(finding.id)!.sourcePath }}</span>
                <i class="ri-arrow-right-up-line" aria-hidden="true" />
              </button>
              <span
                v-else-if="formattedEvidence(finding.id)!.sourcePath"
                class="evidence-source"
                :title="formattedEvidence(finding.id)!.sourcePath"
              >
                <i class="ri-file-code-line" aria-hidden="true" />
                <span>{{ formattedEvidence(finding.id)!.sourcePath }}</span>
              </span>
              <span
                v-for="chip in formattedEvidence(finding.id)!.meta"
                :key="chip.key"
                class="evidence-chip"
              >
                <em>{{ chip.key }}</em> {{ chip.value }}
              </span>
            </div>

            <div
              v-if="formattedEvidence(finding.id)!.entries.length"
              class="evidence-entries"
            >
              <div
                v-for="(entry, idx) in formattedEvidence(finding.id)!.entries"
                :key="`${entry.title}-${idx}`"
                class="evidence-entry"
              >
                <div class="evidence-entry-head">
                  <span v-if="entry.kind" class="evidence-kind">{{ entry.kind }}</span>
                  <button
                    v-if="entry.path && entry.navigable"
                    type="button"
                    class="evidence-path-link"
                    :title="`Open ${entry.path}`"
                    @click="emit('open-evidence-path', entry.path)"
                  >
                    <span>{{ entry.path }}</span>
                    <i class="ri-arrow-right-up-line" aria-hidden="true" />
                  </button>
                  <span
                    v-else-if="entry.path"
                    class="evidence-entry-title"
                    :title="entry.path"
                    >{{ entry.path }}</span
                  >
                  <strong v-else class="evidence-entry-title">{{ entry.title }}</strong>
                  <span v-if="entry.value !== undefined" class="evidence-entry-value">{{
                    entry.value
                  }}</span>
                </div>
                <dl v-if="entry.fields.length" class="evidence-kv-list">
                  <div v-for="field in entry.fields" :key="field.key">
                    <dt>{{ field.key }}</dt>
                    <dd>{{ field.value }}</dd>
                  </div>
                </dl>
              </div>
            </div>

            <dl
              v-if="formattedEvidence(finding.id)!.extras.length"
              class="evidence-kv-list evidence-extras"
            >
              <div
                v-for="extra in formattedEvidence(finding.id)!.extras"
                :key="extra.key"
              >
                <dt>{{ extra.key }}</dt>
                <dd>{{ extra.value }}</dd>
              </div>
            </dl>

            <p
              v-if="
                !formattedEvidence(finding.id)!.sourcePath &&
                !formattedEvidence(finding.id)!.meta.length &&
                !formattedEvidence(finding.id)!.entries.length &&
                !formattedEvidence(finding.id)!.extras.length
              "
              class="empty-note"
            >
              No additional structured fields in this record. Switch to Raw JSON to view
              full payload.
            </p>
          </div>
        </template>
        <p v-else class="evidence-status" role="status">
          {{ evidenceMessage(finding.id) }}
        </p>
      </section>

      <div v-if="isAdvisoryFinding(finding)" class="acknowledgement">
        <template v-if="getAcknowledgement(itemKey(finding.id))">
          <p class="ack-status">
            <i class="ri-check-double-line" aria-hidden="true" />
            <strong>Acknowledged locally</strong>
            <template v-if="getAcknowledgement(itemKey(finding.id))?.reason">
              · {{ getAcknowledgement(itemKey(finding.id))?.reason }}
            </template>
          </p>
          <button type="button" @click="clearAcknowledgement(itemKey(finding.id))">
            Undo acknowledgement
          </button>
        </template>
        <form v-else class="check-actions" @submit.prevent="acknowledge(finding.id)">
          <label class="ack-input-label">
            <span>Reason (optional)</span>
            <input
              v-model="reasons[finding.id]"
              type="text"
              maxlength="500"
              placeholder="Document why this advisory warning is acceptable…"
            />
          </label>
          <button type="submit">Acknowledge</button>
        </form>
      </div>
    </article>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref } from 'vue'
import type { ChecklistFinding } from '@ecos-studio/shared'
import {
  checklistEvidenceLabel,
  useChecklistEvidence,
} from '@/composables/useChecklistEvidence'
import {
  acknowledgeItem,
  clearAcknowledgement,
  getAcknowledgement,
  isAdvisoryFinding,
  type AdvisoryAcknowledgementKey,
} from './advisoryAcknowledgements'
import {
  formatChecklistEvidence,
  type FormattedChecklistEvidence,
} from './checklistEvidenceFormat'

type FindingFilter = 'all' | 'blocking' | 'advisory' | 'passed'

const props = defineProps<{
  findings: ChecklistFinding[]
  blocked: boolean
  runDisabled: boolean
  workspacePath: string
  workspaceRevision?: number
  stepId: string
}>()
const emit = defineEmits<{
  retry: []
  resume: []
  'open-evidence-path': [path: string]
}>()
const { expandedFindingId, evidenceState, toggleFinding } = useChecklistEvidence(
  () => props.workspaceRevision,
)
const filter = ref<FindingFilter>('all')
const reasons = reactive<Record<string, string>>(Object.create(null))
const rawJsonVisible = reactive<Record<string, boolean>>(Object.create(null))
const copiedFindingId = ref<string | null>(null)
let copiedTimer: ReturnType<typeof setTimeout> | undefined

const counts = computed(() => {
  let blocking = 0
  let advisory = 0
  let passed = 0
  for (const finding of props.findings) {
    if (finding.blocked) blocking += 1
    else if (isAdvisoryFinding(finding)) advisory += 1
    else if (finding.state === 'pass') passed += 1
  }
  return { blocking, advisory, passed }
})

const filteredFindings = computed(() => {
  if (filter.value === 'all') return props.findings
  if (filter.value === 'blocking') return props.findings.filter((f) => f.blocked)
  if (filter.value === 'advisory')
    return props.findings.filter((f) => !f.blocked && isAdvisoryFinding(f))
  return props.findings.filter(
    (f) => !f.blocked && !isAdvisoryFinding(f) && f.state === 'pass',
  )
})

function findingToneClass(finding: ChecklistFinding): string {
  if (finding.blocked) return 'blocked is-blocking'
  if (isAdvisoryFinding(finding)) return 'is-advisory'
  if (finding.state === 'pass') return 'is-passed'
  return 'is-neutral'
}

function findingBadgeLabel(finding: ChecklistFinding): string {
  if (finding.blocked) return 'Blocking'
  if (isAdvisoryFinding(finding)) return 'Advisory'
  if (finding.state === 'pass') return 'Passed'
  return finding.state
}

function findingIcon(finding: ChecklistFinding): string {
  if (finding.blocked) return 'ri-close-circle-fill'
  if (isAdvisoryFinding(finding)) return 'ri-error-warning-fill'
  if (finding.state === 'pass') return 'ri-checkbox-circle-fill'
  return 'ri-information-line'
}

function itemKey(itemId: string): AdvisoryAcknowledgementKey {
  return {
    workspacePath: props.workspacePath,
    workspaceRevision: props.workspaceRevision,
    stepId: props.stepId,
    itemId,
  }
}

function acknowledge(itemId: string): void {
  acknowledgeItem(itemKey(itemId), reasons[itemId])
  delete reasons[itemId]
}

function evidenceText(itemId: string): string | undefined {
  const state = evidenceState(itemId)
  if (state?.status === 'ready') return state.text
}

function formattedEvidence(itemId: string): FormattedChecklistEvidence | null {
  const state = evidenceState(itemId)
  if (state?.status !== 'ready') return null
  return formatChecklistEvidence(state.item)
}

function evidenceMessage(itemId: string): string {
  const state = evidenceState(itemId)
  return state?.status === 'unavailable'
    ? checklistEvidenceLabel(state.code)
    : 'Loading evidence…'
}

async function copyEvidence(itemId: string): Promise<void> {
  const text = evidenceText(itemId)
  if (!text) return
  try {
    await navigator.clipboard?.writeText(text)
    copiedFindingId.value = itemId
    clearTimeout(copiedTimer)
    copiedTimer = setTimeout(() => {
      if (copiedFindingId.value === itemId) copiedFindingId.value = null
    }, 1500)
  } catch {
    // Ignore clipboard permission errors in headless environments.
  }
}
</script>

<style scoped>
.inspector-checklist {
  display: grid;
  gap: 8px;
  padding: 10px 12px;
  font-size: 12px;
}

.gate {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  padding: 9px 11px;
  border: 1px solid
    color-mix(in srgb, var(--danger-color, #ef4444) 36%, var(--border-color));
  border-inline-start: 3px solid var(--danger-color, #ef4444);
  border-radius: 6px;
  background: color-mix(in srgb, var(--danger-color, #ef4444) 6%, var(--bg-secondary));
}
.gate-copy strong {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  color: var(--danger-color, #ef4444);
}
.gate-copy p {
  margin: 3px 0 0;
  color: var(--text-secondary);
}

.filter-bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.filter-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 9px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 11px;
  font-weight: 500;
}
.filter-pill span {
  font-variant-numeric: tabular-nums;
  opacity: 0.78;
}
.filter-pill.is-active {
  border-color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 11%, var(--bg-primary));
  color: var(--text-primary);
  font-weight: 600;
}
.filter-pill.is-blocking.is-active {
  border-color: var(--danger-color, #ef4444);
  background: color-mix(in srgb, var(--danger-color, #ef4444) 12%, var(--bg-primary));
  color: var(--danger-color, #ef4444);
}
.filter-pill.is-advisory.is-active {
  border-color: var(--warn-color, #d97706);
  background: color-mix(in srgb, var(--warn-color, #d97706) 12%, var(--bg-primary));
  color: var(--warn-color, #d97706);
}
.filter-pill.is-passed.is-active {
  border-color: var(--success-color, #16a34a);
  background: color-mix(in srgb, var(--success-color, #16a34a) 12%, var(--bg-primary));
  color: var(--success-color, #16a34a);
}

.finding-card {
  min-width: 0;
  padding: 9px 11px;
  border: 1px solid var(--border-color);
  border-inline-start: 3px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
}
.finding-card.is-blocking {
  border-inline-start-color: var(--danger-color, #ef4444);
}
.finding-card.is-advisory {
  border-inline-start-color: var(--warn-color, #d97706);
}
.finding-card.is-passed {
  border-inline-start-color: var(--success-color, #16a34a);
}

.finding-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}
.finding-title-group {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.finding-card.is-blocking .finding-title-group i {
  color: var(--danger-color, #ef4444);
}
.finding-card.is-advisory .finding-title-group i {
  color: var(--warn-color, #d97706);
}
.finding-card.is-passed .finding-title-group i {
  color: var(--success-color, #16a34a);
}

.finding-badge {
  flex: none;
  padding: 2px 7px;
  border-radius: 999px;
  font-size: 10.5px;
  font-weight: 600;
  line-height: 1.2;
}
.finding-badge.is-blocking {
  background: color-mix(in srgb, var(--danger-color, #ef4444) 12%, transparent);
  color: var(--danger-color, #ef4444);
}
.finding-badge.is-advisory {
  background: color-mix(in srgb, var(--warn-color, #d97706) 13%, transparent);
  color: var(--warn-color, #d97706);
}
.finding-badge.is-passed {
  background: color-mix(in srgb, var(--success-color, #16a34a) 12%, transparent);
  color: var(--success-color, #16a34a);
}
.finding-badge.is-neutral {
  background: var(--bg-secondary);
  color: var(--text-secondary);
}

.finding-summary,
.finding-reconciled,
.empty-note,
.evidence-status {
  margin: 5px 0 0;
  color: var(--text-secondary);
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.finding-controls {
  margin-top: 7px;
}
.evidence-toggle {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  padding: 3px 8px;
  font-size: 11px;
  font-weight: 500;
}

.evidence-panel {
  margin-top: 8px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-secondary);
  overflow: hidden;
}
.evidence-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border-color);
  background: color-mix(in srgb, var(--bg-primary) 55%, var(--bg-secondary));
}
.evidence-mode-group {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
}
.evidence-mode-btn {
  border: 0;
  padding: 2px 7px;
  border-radius: 3px;
  background: transparent;
  color: var(--text-secondary);
  font-size: 10.5px;
  font-weight: 500;
}
.evidence-mode-btn.is-active {
  background: color-mix(in srgb, var(--accent-color) 14%, var(--bg-secondary));
  color: var(--text-primary);
  font-weight: 600;
}
.evidence-copy-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 7px;
  font-size: 10.5px;
}

.evidence-structured {
  display: grid;
  gap: 8px;
  padding: 9px 10px;
}
.evidence-meta-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}
.evidence-source {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  overflow: hidden;
  padding: 2px 7px;
  border: 1px solid var(--border-color);
  border-radius: 4px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font:
    500 10.5px/1.3 ui-monospace,
    monospace;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.evidence-chip {
  padding: 2px 6px;
  border-radius: 4px;
  background: color-mix(in srgb, var(--text-secondary) 10%, transparent);
  color: var(--text-primary);
  font-size: 10.5px;
}
.evidence-chip em {
  font-style: normal;
  color: var(--text-secondary);
  margin-inline-end: 3px;
}

.evidence-entries {
  display: grid;
  gap: 6px;
}
.evidence-entry {
  padding: 7px 9px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
}
.evidence-entry-head {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.evidence-kind {
  padding: 1px 5px;
  border-radius: 3px;
  background: color-mix(in srgb, var(--accent-color) 12%, transparent);
  color: var(--accent-color);
  font:
    600 10px/1.2 ui-monospace,
    monospace;
  text-transform: uppercase;
}
.evidence-entry-title {
  font-size: 11.5px;
  font-family: ui-monospace, monospace;
}
.evidence-path-link {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  overflow: hidden;
  padding: 1px 6px;
  border-color: color-mix(in srgb, var(--accent-color) 35%, var(--border-color));
  color: var(--accent-color);
  font:
    500 11px/1.3 ui-monospace,
    monospace;
}
.evidence-path-link span,
.evidence-source span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.evidence-entry-value {
  margin-inline-start: auto;
  padding: 1px 6px;
  border-radius: 4px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font:
    600 11.5px/1.3 ui-monospace,
    monospace;
  font-variant-numeric: tabular-nums;
}

.evidence-kv-list {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 6px 14px;
  margin: 6px 0 0;
  padding-top: 6px;
  border-top: 1px dashed var(--border-color);
  font-size: 11px;
}
.evidence-extras {
  margin-top: 0;
  padding: 6px 9px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
}
.evidence-kv-list > div {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.evidence-kv-list dt {
  flex: none;
  color: var(--text-secondary);
  font-family: ui-monospace, monospace;
}
.evidence-kv-list dd {
  margin: 0;
  min-width: 0;
  font-family: ui-monospace, monospace;
  font-variant-numeric: tabular-nums;
  white-space: normal;
  overflow-wrap: anywhere;
}

.evidence-raw {
  overflow: auto;
  margin: 0;
  max-height: 240px;
  padding: 9px 10px;
  font:
    400 11px/1.5 ui-monospace,
    monospace;
}
.evidence-status {
  padding: 9px 10px;
  margin: 0;
}

.acknowledgement {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 6px 10px;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--border-color);
}
.ack-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  margin: 0;
  color: var(--success-color, #16a34a);
}
.check-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  flex: 1;
}
.ack-input-label {
  display: flex;
  flex: 1;
  min-width: 200px;
  align-items: center;
  gap: 6px;
  color: var(--text-secondary);
  font-size: 11px;
}
.ack-input-label input {
  flex: 1;
  min-width: 140px;
}

button,
input {
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 4px 8px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 11.5px;
}
.btn-primary {
  border-color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-primary));
  color: var(--accent-color);
  font-weight: 600;
}
button:not(:disabled) {
  cursor: pointer;
}
button:hover:not(:disabled) {
  border-color: var(--accent-color);
}
button:disabled {
  opacity: 0.55;
}
</style>
