<script setup lang="ts">
import { duration, width } from '../../analysisFormat'
import { formatValue } from '../qualityLabels'
import type { Distribution, TuningProps } from './tuningModel'
import { useTuningLabels } from './tuningLabels'

const props = defineProps<{
  locale: TuningProps['locale']
  data: Distribution | null
  current: number | null
  ceiling: number
  unit: 's' | 'MiB'
}>()
const { t } = useTuningLabels(props)
const format = (number: number | null) =>
  props.unit === 's' ? duration(number) : formatValue(number, props.unit)
const pct = (number: number) =>
  width(props.ceiling > 0 ? (100 * number) / props.ceiling : 0)
</script>
<template>
  <div class="qt-range">
    <div class="ea-toolbar">
      <strong>{{ format(data?.median ?? null) }}</strong>
      <span v-if="data?.count === 1" class="qt-note">{{
        t('Single sample', '单次参考')
      }}</span>
      <span v-else-if="data" class="qt-note">n = {{ data.count }}</span>
      <span v-else class="qt-note">{{ t('No estimate', '暂无估计') }}</span>
    </div>
    <div v-if="data" aria-hidden="true" class="qt-ruler">
      <i
        v-if="data.count > 1"
        :style="{ left: pct(data.min), width: pct(data.max - data.min) }"
      />
      <b :style="{ left: pct(data.median) }" />
    </div>
    <span v-if="data && data.count > 1" class="qt-note">
      {{ format(data.min) }} – {{ format(data.max) }} · P90 {{ format(data.p90) }}
    </span>
    <span class="qt-note">{{ t('Current', '本次实测') }} {{ format(current) }}</span>
  </div>
</template>
<style scoped>
.qt-range {
  text-align: start;
  min-width: 155px;
}
.qt-ruler {
  position: relative;
  height: 4px;
  margin: 5px 3px;
  border-radius: 4px;
  background: var(--bg-tertiary);
}
.qt-ruler i,
.qt-ruler b {
  position: absolute;
  height: 100%;
  border-radius: 3px;
  background: var(--accent-color);
}
.qt-ruler i {
  opacity: 0.42;
}
.qt-ruler b {
  top: -2px;
  width: 3px;
  height: 8px;
  transform: translateX(-50%);
}
</style>
