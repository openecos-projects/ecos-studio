<script setup lang="ts">
import { computed, ref } from 'vue'
import Dialog from 'primevue/dialog'
import { reciprocalClockValue, type inspectClockConstraint } from './clockInspector'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{
  frequency?: number | null
  constraint: ReturnType<typeof inspectClockConstraint>
  loading: boolean
  sourcesAvailable: boolean
  sweepAvailable: boolean
}>()
const emit = defineEmits<{ close: []; source: [file: string]; params: []; sweep: [] }>()
const { w } = useWorkbenchI18n()
const frequency = ref(format(props.frequency))
const period = ref(format(reciprocalClockValue(props.frequency)))
const targetPeriod = computed(() => reciprocalClockValue(props.frequency))

function format(value?: number | null) {
  return value == null || !Number.isFinite(value) || value <= 0
    ? ''
    : String(Number(value.toPrecision(8)))
}
function update(field: 'frequency' | 'period', event: Event) {
  const input = event.target as HTMLInputElement
  const converted = format(reciprocalClockValue(input.valueAsNumber))
  frequency.value = field === 'frequency' ? input.value : converted
  period.value = field === 'period' ? input.value : converted
}
</script>

<template>
  <Dialog
    :visible="true"
    modal
    :draggable="false"
    :header="w('clockInspector')"
    class="wb-dialog surface-popover"
    @update:visible="!$event && emit('close')"
  >
    <div class="wb-stack">
      <div v-if="targetPeriod !== null" class="wb-row">
        <strong>{{ w('configuredClock') }}</strong>
        <span class="wb-pill font-mono-tech"
          >{{ format(props.frequency) }} MHz · {{ format(targetPeriod) }} ns</span
        >
      </div>
      <p v-if="loading" role="status">{{ w('clockFileLoading') }}</p>
      <p v-else-if="!constraint" class="wb-muted">{{ w('clockFileMissing') }}</p>
      <div v-else class="wb-row">
        <code>{{ constraint.file }}</code>
        <span v-if="constraint.periodNs !== null" class="wb-pill font-mono-tech">
          {{ w('constrainedClock') }} · {{ format(constraint.periodNs) }} ns ·
          {{ format(reciprocalClockValue(constraint.periodNs)) }} MHz
        </span>
      </div>
      <p class="wb-muted">{{ w('clockRule') }}</p>
      <div class="wb-row">
        <label class="wb-stack">
          {{ w('clockFrequency') }}
          <input
            class="wb-input"
            type="number"
            step="any"
            :value="frequency"
            @input="update('frequency', $event)"
          />
        </label>
        <label class="wb-stack">
          {{ w('clockPeriod') }}
          <input
            class="wb-input"
            type="number"
            step="any"
            :value="period"
            @input="update('period', $event)"
          />
        </label>
      </div>
      <div class="wb-row">
        <button
          v-if="constraint && sourcesAvailable"
          class="wb-button wb-primary"
          @click="emit('source', constraint.file)"
        >
          {{ w('openSdc') }}
        </button>
        <button class="wb-button" @click="emit('params')">{{ w('openParams') }}</button>
        <button class="wb-button" :disabled="!sweepAvailable" @click="emit('sweep')">
          {{ w('forkFrequency') }}
        </button>
      </div>
    </div>
  </Dialog>
</template>
