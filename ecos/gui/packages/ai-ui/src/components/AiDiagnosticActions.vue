<script setup lang="ts">
import type {
  AiActionSuggestion,
  AiKnownCaseMatch,
  AiRepairFieldSpec,
} from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
import AiActionChips from './AiActionChips.vue'

defineProps<{
  data: {
    actions: AiActionSuggestion[]
    knownCase?: AiKnownCaseMatch | null
    repairFields?: AiRepairFieldSpec[]
    rerunFromStep?: string | null
    preferFork?: boolean
  }
  busy?: boolean
}>()
defineEmits<{
  askAi: []
  action: [action: AiActionSuggestion]
  applyRepair: [payload: { fields: AiRepairFieldSpec[]; rerunFromStep?: string | null }]
}>()
</script>
<template>
  <aside v-if="data.knownCase" aria-label="已知案例">
    <strong
      >{{ data.knownCase.calibrated ? '已校准案例' : '已知案例' }} ·
      {{ data.knownCase.title }}</strong
    >
    <p>{{ data.knownCase.advice }}</p>
  </aside>
  <div v-if="data.repairFields?.length">
    <strong>修复预览</strong>
    <dl>
      <template v-for="field in data.repairFields" :key="field.key">
        <dt>
          {{ field.label }}<br /><code>{{ field.key }}</code>
        </dt>
        <dd>
          {{ field.currentValue ?? '未设置' }} →
          <strong>{{ field.recommendedValue }} {{ field.unit }}</strong> <br /><small>{{
            field.rationale
          }}</small>
        </dd>
      </template>
    </dl>
    <p v-if="data.rerunFromStep">
      从 <code>{{ data.rerunFromStep }}</code> 重新运行
    </p>
    <p v-if="data.preferFork">建议先在副本中验证。</p>
  </div>
  <AiActionChips
    v-if="data.actions.length"
    aria-label="诊断操作"
    :actions="data.actions"
    :disabled="busy"
    @select="$emit('action', $event)"
  />
  <footer>
    <button
      v-if="data.repairFields?.length"
      type="button"
      class="primary"
      :disabled="busy"
      @click="
        $emit('applyRepair', {
          fields: data.repairFields,
          rerunFromStep: data.rerunFromStep,
        })
      "
    >
      <AiIcon name="shield" />应用修复
    </button>
    <button type="button" :disabled="busy" @click="$emit('askAi')">
      <AiIcon name="spark" />问问 AI 排查
    </button>
  </footer>
</template>
<style scoped src="./card.css"></style>
<style scoped>
aside {
  background: var(--ecos-ai-surface-alt);
  padding: 0.625rem;
  border-radius: var(--ecos-ai-radius);
}
aside strong {
  display: inline-block;
  border-radius: 1rem;
  color: var(--ecos-ai-accent);
  background: var(--ecos-ai-accent-soft);
  padding: 0.125rem 0.5rem;
}
dl,
aside p {
  margin-block: 0.375rem;
}
</style>
