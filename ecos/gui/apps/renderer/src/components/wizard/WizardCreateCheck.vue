<template>
  <section
    v-if="createCheckState !== 'idle'"
    class="mt-5 space-y-3 rounded-xl border border-(--border-color) bg-(--bg-secondary)/20 p-5 text-sm"
    data-testid="workspace-create-check"
    aria-live="polite"
  >
    <h3 class="font-semibold text-(--text-primary)">
      {{ t('eccCreateCheck') }}
    </h3>
    <p v-if="createCheckState === 'checking'" class="text-(--text-secondary)">
      <i class="ri-loader-4-line mr-1 animate-spin" aria-hidden="true"></i>
      {{ t('createCheckRunning') }}
    </p>
    <p v-else-if="createCheckState === 'failed'" class="text-xs text-(--text-secondary)">
      <i class="ri-information-line mr-1" aria-hidden="true"></i>
      {{ t('createCheckFailed') }}
    </p>
    <p
      v-else-if="createCheck?.availability === 'unavailable'"
      class="text-xs text-(--text-secondary)"
      data-testid="workspace-create-check-unavailable"
    >
      <i class="ri-information-line mr-1" aria-hidden="true"></i>
      {{
        createCheck.pendingProjectChanges
          ? t('createCheckPendingInputs')
          : createCheck.reason || t('eccChecksOnCreate')
      }}
    </p>
    <template v-else-if="createCheck">
      <ul v-if="createErrors.length" class="space-y-2">
        <li
          v-for="(issue, index) in createErrors"
          :key="`error-${index}`"
          class="rounded-lg border border-red-300/60 bg-red-500/5 px-3 py-2 text-xs leading-5 text-red-600"
          data-testid="workspace-create-check-error"
        >
          <i class="ri-error-warning-line mr-1" aria-hidden="true"></i>
          <span class="font-semibold">{{ issue.code }}</span>
          <span v-if="issueReason(issue)">: {{ issueReason(issue) }}</span>
          <span class="block text-(--text-secondary)">ecc {{ issue.path }}</span>
        </li>
      </ul>
      <ul v-if="createWarnings.length" class="space-y-2">
        <li
          v-for="(issue, index) in createWarnings"
          :key="`warning-${index}`"
          class="rounded-lg border border-amber-300/60 bg-amber-500/5 px-3 py-2 text-xs leading-5 text-amber-700"
          data-testid="workspace-create-check-warning"
        >
          <i class="ri-alert-line mr-1" aria-hidden="true"></i>
          <span class="font-semibold">{{ issue.code }}</span>
          <span v-if="issueReason(issue)">: {{ issueReason(issue) }}</span>
          <span class="block text-(--text-secondary)">ecc {{ issue.path }}</span>
        </li>
      </ul>
      <p
        v-if="!createErrors.length && !createWarnings.length"
        class="text-xs text-green-600"
      >
        <i class="ri-checkbox-circle-fill mr-1" aria-hidden="true"></i>
        {{ t('noCreateIssues') }}
      </p>
      <p
        v-if="createCheck.plan"
        class="text-xs text-(--text-secondary)"
        data-testid="workspace-create-check-plan"
      >
        {{
          t('eccPlanSteps', {
            steps: createCheck.plan.steps.map(stepTitleFor).join(' → '),
          })
        }}
      </p>
      <p class="text-xs text-(--text-secondary)">
        {{ t('createCheckDescription') }}
      </p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import type { EccWorkspaceCreateValidationResult } from '@ecos-studio/shared'
import type { WorkspaceCreateValidationState } from '@/composables/useWorkspaceCreateValidation'
import { useI18n } from '@/i18n'

type ValidationIssue = EccWorkspaceCreateValidationResult['issues'][number]
defineProps<{
  createCheck: EccWorkspaceCreateValidationResult | null
  createCheckState: WorkspaceCreateValidationState
  createErrors: readonly ValidationIssue[]
  createWarnings: readonly ValidationIssue[]
}>()
const { t } = useI18n()

function issueReason(issue: { details: Record<string, unknown> }): string {
  const { path, reason } = issue.details
  return [reason, path].filter((value) => typeof value === 'string' && value).join(' ')
}
</script>
