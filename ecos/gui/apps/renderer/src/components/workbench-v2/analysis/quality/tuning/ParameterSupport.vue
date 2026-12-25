<script setup lang="ts">
import { computed } from 'vue'
import type { TuningProps, TuningReport } from './tuningModel'
import { useTuningLabels } from './tuningLabels'

type Support = NonNullable<TuningReport['parameters']['records'][number]['support']>
const props = defineProps<Pick<TuningProps, 'locale'> & { support: Support }>()
const { t, term } = useTuningLabels(props)
const facts = computed(() => {
  const s = props.support
  return [
    [t('ECC catalog', 'ECC 参数目录'), t('Listed', '已收录')],
    [t('Native support', '原生工具支持'), term('native_' + s.native)],
    [t('Used in this run', '本次运行实际使用'), term('consumption_' + s.consumption)],
    [
      t('Improvement from this change', '可归因的改善'),
      s.improved === null
        ? t('Unverified', '未核实')
        : s.improved
          ? t('Measured', '实测改善')
          : t('No gain', '未改善'),
    ],
    [
      t('Eligible for guidance', '调优候选资格'),
      s.recommendable ? t('Eligible', '可参与筛选') : t('Ineligible', '不参与筛选'),
    ],
  ]
})
</script>
<template>
  <section
    class="qt-support ea-stack"
    :aria-label="t('Parameter evidence', '参数支持依据')"
  >
    <dl class="qt-checks">
      <div v-for="[label, finding] in facts" :key="label">
        <dt class="qt-note">{{ label }}</dt>
        <dd>{{ finding }}</dd>
      </div>
    </dl>
    <div
      v-if="support.native === 'unsupported' || support.consumption === 'not_consumed'"
      class="ea-note"
      data-tone="warn"
    >
      {{
        support.native === 'unsupported'
          ? t(
              'The inspected source does not support this parameter.',
              '核对的原生工具源码不支持此参数。',
            )
          : t(
              'The tool did not use this parameter in the recorded run.',
              '记录的运行中工具没有使用此参数。',
            )
      }}
      {{
        t(
          'Existing settings are preserved. ECC excludes this parameter from guidance.',
          '保留原配置，ECC 不对此参数生成调参建议。',
        )
      }}
    </div>
    <div
      v-if="support.basis === 'source' && support.sourceVersion"
      class="qt-note qt-version"
    >
      {{ t('Inspected source', '核对的源码版本') }} ·
      <code>{{ support.sourceVersion }}</code>
      <span>{{
        t(
          'The running tool may have a different build.',
          '实际运行的工具版本仍需单独核实。',
        )
      }}</span>
    </div>
  </section>
</template>

<style scoped>
.qt-support {
  border-top: 1px solid var(--border-subtle);
  padding-top: 8px;
}
.qt-checks {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(125px, 100%), 1fr));
  gap: 8px;
  margin: 0;
}
.qt-checks dd {
  margin: 0;
}
.qt-version span {
  display: block;
}
</style>
