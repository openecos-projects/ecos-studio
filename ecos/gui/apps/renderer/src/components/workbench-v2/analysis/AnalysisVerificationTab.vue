<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useAnalysisI18n } from './analysisI18n'
import { gateCounts, gateTones } from './analysisBlockers'
import type { VerificationProps, VerificationEvents, AnalysisKpi } from './analysisTypes'
import { num } from './analysisFormat'
import AnalysisKpiStrip from './AnalysisKpiStrip.vue'
import AnalysisEmptyState from './AnalysisEmptyState.vue'
import ViolationMatrix from './ViolationMatrix.vue'
import VerificationLvs from './VerificationLvs.vue'
import VerificationLec from './VerificationLec.vue'
const props = defineProps<VerificationProps>()
const emit = defineEmits<VerificationEvents>()
const { t } = useAnalysisI18n()
const gates = ['drc', 'lvs', 'antenna', 'lec'] as const
const selected = ref<(typeof gates)[number]>('drc')
const items = computed<AnalysisKpi[]>(() => {
  const v = props.verification
  if (!v) return []
  const counts = gateCounts(v)
  const tones = gateTones(v)
  return gates.map((key) => ({
    label: t(key === 'lec' ? 'postroutelec' : key),
    tone: tones[key],
    value: !v[key].available
      ? t('not-run')
      : key === 'lec'
        ? t(v.lec.status)
        : num(counts[key]),
    detail:
      key === 'lec'
        ? (v.lec.satResult ?? '')
        : v[key].available
          ? t('violations') +
            ' · ' +
            t(
              tones[key] === 'good'
                ? 'pass'
                : tones[key] === 'bad'
                  ? 'fail'
                  : tones[key] === 'warn'
                    ? 'warn'
                    : 'unknown',
            )
          : '',
  }))
})
watch(
  () => props.verification,
  (v) => {
    if (v) {
      const tones = gateTones(v)
      selected.value = gates.find((key) => tones[key] === 'bad') ?? 'drc'
    }
  },
  { immediate: true },
)
</script>
<template>
  <div class="ea-view">
    <AnalysisEmptyState
      v-if="!verification || !gates.some((k) => verification?.[k].available)"
      :step="gates.map((k) => t(k === 'lec' ? 'postroutelec' : k)).join(' / ')"
      :loading="loading"
      @go-flow="emit('go-flow')"
    />
    <template v-else>
      <header class="ea-toolbar">
        <h3>{{ t('verification') }}</h3>
        <button
          v-if="selected !== 'lec'"
          class="ea-btn"
          type="button"
          :disabled="!verification[selected].available"
          @click="
            emit('open-layout', selected === 'antenna' ? 'antenna_check' : selected)
          "
        >
          {{ t('layout') }} ↗
        </button>
      </header>
      <AnalysisKpiStrip
        :items="items"
        interactive
        :selected="gates.indexOf(selected)"
        @select="selected = gates[$event]"
      />
      <AnalysisEmptyState
        v-if="!verification[selected].available"
        :step="t(selected === 'lec' ? 'postroutelec' : selected)"
        @go-flow="emit('go-flow')"
      />
      <VerificationLec v-else-if="selected === 'lec'" :lec="verification.lec" />
      <VerificationLvs v-else-if="selected === 'lvs'" :lvs="verification.lvs" />
      <ViolationMatrix
        v-else
        :key="selected"
        :gate="selected"
        :verification="verification"
        :tone="gateTones(verification)[selected]"
      />
    </template>
  </div>
</template>
