<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { flowStepRegistry } from '@ecos-studio/shared'
import type { SweepBatchRecord } from '@ecos-studio/shared'
import { planParameterSweep, type SweepPlan } from './sweepPlanner'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  workspaces: { id: string }[]
  sourceId: string
  occupiedIds: string[]
  busy?: boolean
  error?: string
}>()
const emit = defineEmits<{ close: []; create: [plan: SweepPlan] }>()
const t = useProjectHubI18n()
const sourceWorkspaceId = ref(props.sourceId || props.workspaces[0]?.id || '')
const kind = ref<SweepBatchRecord['kind']>('parameter')
const prefix = ref('sweep')
const key = ref('place.target_density')
const values = ref('')
const requestedStep = ref('')
const steps = flowStepRegistry.filter((step) => !step.flowStartDisabled)
const result = computed(() =>
  planParameterSweep({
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
    :header="t('sweep')"
    :style="{ width: 'min(38rem, 94vw)' }"
    @update:visible="!$event && emit('close')"
  >
    <form
      class="hub-form hub-sweep-form"
      @submit.prevent="result.plan && emit('create', result.plan)"
    >
      <label
        ><span>{{ t('source') }}</span
        ><select v-model="sourceWorkspaceId" :disabled="busy">
          <option
            v-for="workspace in workspaces"
            :key="workspace.id"
            :value="workspace.id"
          >
            {{ workspace.id }}
          </option>
        </select></label
      >
      <label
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
      <label
        ><span>{{ t('startStep') }}</span
        ><select v-model="requestedStep" :disabled="busy">
          <option value="">{{ t('earliest') }}</option>
          <option v-for="step in steps" :key="step.id" :value="step.id">
            {{ step.label }}
          </option>
        </select></label
      >
      <label v-if="kind === 'parameter'" class="hub-span"
        ><span>{{ t('parameter') }}</span
        ><input v-model="key" required :disabled="busy"
      /></label>
      <label class="hub-span"
        ><span>{{ t(kind === 'frequency' ? 'frequencies' : 'values') }}</span
        ><input
          v-model="values"
          required
          :disabled="busy"
          :placeholder="kind === 'frequency' ? '80, 100, 120' : '0.55, 0.65, 0.75'"
      /></label>
      <div v-if="result.plan" class="hub-row hub-span" aria-live="polite">
        <strong>{{ t('startStep') }} · {{ result.plan.fromStep }}</strong>
        <span
          v-for="variant in result.plan.variants"
          :key="variant.id"
          class="hub-chip font-mono-tech"
          >{{ variant.id }}</span
        >
      </div>
      <p v-else-if="values && result.error" class="hub-span hub-error" role="status">
        {{ t(`${result.error}Error`) }}
      </p>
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
