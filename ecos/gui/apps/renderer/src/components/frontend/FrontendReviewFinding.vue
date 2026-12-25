<template>
  <article class="finding">
    <div class="meta">
      <span class="level" :class="issue.waived ? 'waived' : issue.severity">{{
        issue.waived ? 'Waived' : issue.severity
      }}</span>
      <span>{{ issue.category }}</span>
      <span v-if="issue.confidence">{{ ui('{0} confidence', issue.confidence) }}</span>
      <span v-if="issue.ownership">{{ issue.ownership }}</span>
    </div>
    <h3 data-user-content>{{ issue.title }}</h3>
    <slot />
    <p data-user-content v-if="issue.detail">{{ issue.detail }}</p>
    <div v-if="issue.evidenceLabel || issue.anchor" class="evidence" data-user-content>
      <code v-if="issue.anchor">{{ issue.anchor }}</code>
      <small v-if="issue.evidenceLabel">{{ issue.evidenceLabel }}</small>
    </div>
    <div v-if="issue.recommendation" class="suggestion">
      <strong
        ><i aria-hidden="true" class="ri-lightbulb-line"></i>
        {{ ui('Recommendation') }}</strong
      >
      <p data-user-content>{{ issue.recommendation }}</p>
    </div>
    <p v-if="issue.waived && issue.waiver?.reason">
      {{ ui('Waiver ·') }} <span data-user-content>{{ issue.waiver.reason }}</span>
    </p>
  </article>
</template>
<script setup lang="ts">
import { ui } from '@/i18n/messages'
import type { ReviewFinding } from './reviewDiagnostics'
defineProps<{ issue: ReviewFinding }>()
</script>
<style scoped>
.finding {
  display: grid;
  gap: 9px;
  align-content: start;
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: text;
  color: var(--text-primary);
}
.meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 10px;
  font-size: 11px;
  color: var(--text-secondary);
}
.level {
  background: var(--info-bg);
  color: var(--info-color);
  border-radius: 4px;
  padding: 1px 7px;
  font-weight: 600;
  text-transform: capitalize;
}
.level.warning {
  color: var(--warn-color);
  background: var(--warn-bg);
}
.level.error {
  color: var(--danger-color);
  background: var(--danger-bg);
}
.level.waived {
  color: var(--text-secondary);
  background: var(--bg-secondary);
}
h3,
p {
  margin: 0;
}
h3 {
  font-size: 14px;
  font-weight: 650;
  line-height: 1.35;
}
.evidence {
  background: var(--bg-secondary);
  padding: 7px 10px;
  border-radius: 5px;
  display: grid;
  gap: 2px;
}
code {
  white-space: pre-wrap;
}
small {
  font-size: 11.5px;
  color: var(--text-secondary);
}
.suggestion {
  border-left: 2px solid var(--accent-color);
  padding-left: 10px;
}
strong {
  font-weight: 600;
  display: block;
  margin-bottom: 2px;
}
strong i {
  color: var(--accent-ink);
}
</style>
