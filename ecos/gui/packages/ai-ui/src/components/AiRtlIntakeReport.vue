<script setup lang="ts">
import type { AiPhasedIntakeReport } from '@ecos/ai-core'
import AiIcon from './AiIcon.vue'
defineProps<{ report: AiPhasedIntakeReport; loadingVerification?: boolean }>()
const stages = [
  ['structure', '0–1s 结构识别'],
  ['designability', '1–5s 词法体检'],
  ['verification', '工具链校验'],
] as const
const labels = {
  pass: '通过',
  warn: '有警告',
  fail: '未通过',
  pending: '待检查',
  unavailable: '不可用',
}
</script>

<template>
  <section class="ecos-ai card" aria-label="RTL 分阶段预检">
    <ol aria-live="polite">
      <li v-for="[key, title] in stages" :key="key">
        <header>
          <strong>{{ title }}</strong>
          <span class="pill" :data-state="report[key].state">
            {{
              key === 'verification' &&
              loadingVerification &&
              report[key].state === 'pending'
                ? '校验中…'
                : labels[report[key].state]
            }}
          </span>
        </header>
        <p>{{ report[key].summary }}</p>
      </li>
    </ol>
    <ul v-if="report.designability.findings.length">
      <li v-for="(item, index) in report.designability.findings.slice(0, 6)" :key="index">
        <code>{{ item.file }}:{{ item.line }}</code> {{ item.message }}
      </li>
    </ul>
    <div v-if="report.mpc66Check">
      <span
        class="pill"
        :data-state="
          !report.mpc66Check.checked
            ? 'pending'
            : report.mpc66Check.passed
              ? 'pass'
              : 'fail'
        "
      >
        <AiIcon name="shield" /> MPC66
        {{
          !report.mpc66Check.checked
            ? '待检查'
            : report.mpc66Check.passed
              ? '通过'
              : '未通过'
        }}
      </span>
      <ul v-if="report.mpc66Check.issues.length">
        <li v-for="(issue, index) in report.mpc66Check.issues" :key="index">
          {{ issue.message }}
        </li>
      </ul>
    </div>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped src="./status.css"></style>
<style scoped>
ol {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
  gap: 0.75rem;
  list-style: none;
  margin: 0;
  padding: 0;
}
ol li {
  border-inline-start: 2px solid var(--ecos-ai-border);
  padding-inline-start: 0.75rem;
}
p {
  color: var(--ecos-ai-text-muted);
  margin-top: 0.35rem;
  font-size: 0.82rem;
}
li code {
  color: var(--ecos-ai-warn);
}
</style>
