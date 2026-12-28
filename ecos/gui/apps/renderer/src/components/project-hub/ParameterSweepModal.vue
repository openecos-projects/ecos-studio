<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { activeFlowStepRegistry } from '@ecos-studio/shared'
import type { SweepBatchRecord } from '@ecos-studio/shared'
import { planParameterSweep, planRecipeSweep, type SweepPlan } from './sweepPlanner'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  workspaces: { id: string }[]
  sourceId: string
  occupiedIds: string[]
  busy?: boolean
  error?: string
  initialKind?: 'parameter' | 'frequency'
  recipe?: {
    prefix: string
    fromStep?: string
    changes: readonly { key: string; current: number; proposed: number }[]
  }
}>()
const emit = defineEmits<{ close: []; create: [plan: SweepPlan] }>()
const t = useProjectHubI18n()
const sourceWorkspaceId = ref(props.sourceId || props.workspaces[0]?.id || '')
const kind = ref<SweepBatchRecord['kind']>(props.initialKind ?? 'parameter')
const prefix = ref(props.recipe?.prefix ?? 'sweep')
const key = ref('place.target_density')
const values = ref('')
const requestedStep = ref('')
const steps = activeFlowStepRegistry.filter((step) => !step.flowStartDisabled)
const result = computed(() =>
  props.recipe
    ? planRecipeSweep({
        sourceWorkspaceId: props.sourceId,
        prefix: prefix.value,
        changes: props.recipe.changes,
        requestedStep: props.recipe.fromStep,
        occupiedIds: props.occupiedIds,
      })
    : planParameterSweep({
        kind: kind.value,
        sourceWorkspaceId: sourceWorkspaceId.value,
        prefix: prefix.value,
        key: key.value,
        values: values.value,
        requestedStep: requestedStep.value,
        occupiedIds: props.occupiedIds,
      }),
)
</script>

<template>
  <Dialog
    :visible="true"
    modal
    :closable="!busy"
    :close-on-escape="!busy"
    :header="t(recipe ? 'abSweep' : 'sweep')"
    :style="{ width: 'min(38rem, 94vw)' }"
    @update:visible="!$event && emit('close')"
  >
    <form
      class="hub-form hub-sweep-form"
      @submit.prevent="result.plan && emit('create', result.plan)"
    >
      <label
        ><span>{{ t('source') }}</span
        ><select v-model="sourceWorkspaceId" :disabled="busy || !!recipe">
          <option
            data-user-content
            v-for="workspace in workspaces"
            :key="workspace.id"
            :value="workspace.id"
          >
            {{ workspace.id }}
          </option>
        </select></label
      >
      <label v-if="!recipe"
        ><span>{{ t('sweep') }}</span
        ><select v-model="kind" :disabled="busy">
          <option value="parameter">{{ t('sweep') }}</option>
          <option value="frequency">{{ t('frequencySweep') }}</option>
        </select></label
      >
      <label
        ><span>{{ t('prefix') }}</span
        ><input v-model="prefix" required :disabled="busy"
      /></label>
      <label v-if="!recipe"
        ><span>{{ t('startStep') }}</span
        ><select v-model="requestedStep" :disabled="busy">
          <option value="">{{ t('earliest') }}</option>
          <option v-for="step in steps" :key="step.id" :value="step.id">
            {{ step.label }}
          </option>
        </select></label
      >
      <label v-if="!recipe && kind === 'parameter'" class="hub-span"
        ><span>{{ t('parameter') }}</span
        ><input v-model="key" required :disabled="busy"
      /></label>
      <label v-if="!recipe" class="hub-span"
        ><span>{{ t(kind === 'frequency' ? 'frequencies' : 'values') }}</span
        ><input
          v-model="values"
          required
          :disabled="busy"
          :placeholder="kind === 'frequency' ? '80, 100, 120' : '0.55, 0.65, 0.75'"
      /></label>
      <div v-if="result.plan" class="hub-row hub-span" aria-live="polite">
        <strong>{{ t('startStep') }} · {{ stepTitleFor(result.plan.fromStep) }}</strong>
        <span
          v-for="variant in result.plan.variants"
          :key="variant.id"
          class="hub-chip font-mono-tech"
          >{{ variant.id }}</span
        >
      </div>
      <p
        v-else-if="(recipe || values) && result.error"
        class="hub-span hub-error"
        role="status"
      >
        {{ t(`${result.error}Error`) }}
      </p>
      <table v-if="recipe" class="hub-table hub-span">
        <thead>
          <tr>
            <th>{{ t('parameter') }}</th>
            <th>{{ t('control') }}</th>
            <th>{{ t('variant') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="change in recipe.changes" :key="change.key">
            <th scope="row">{{ change.key }}</th>
            <td>{{ change.current }}</td>
            <td>{{ change.proposed }}</td>
          </tr>
        </tbody>
      </table>
      <p v-if="error" class="hub-error hub-span" role="alert">{{ error }}</p>
      <div class="hub-row hub-span">
        <button type="submit" :disabled="busy || !result.plan">
          {{ t(busy ? 'buildWorking' : 'buildSweep') }}</button
        ><button type="button" :disabled="busy" @click="emit('close')">
          {{ t('cancel') }}
        </button>
      </div>
    </form>
  </Dialog>
</template>
