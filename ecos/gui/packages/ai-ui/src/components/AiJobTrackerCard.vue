<script setup lang="ts">
import type { AiJobTrackerItemData } from '@ecos/ai-core'
defineProps<{ jobs: readonly AiJobTrackerItemData[] }>()
defineEmits<{ cancel: [jobId: string]; openLog: [jobId: string] }>()
const states = {
  queued: '排队中',
  running: '运行中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  oom_killed: '内存超限',
  timeout: '已超时',
}
</script>
<template>
  <section class="ecos-ai card" aria-label="任务进度">
    <p v-if="!jobs.length" role="status">暂无任务</p>
    <article v-for="job in jobs" :key="job.jobId">
      <header>
        <h3>{{ job.title || job.jobId }}</h3>
        <span role="status" :data-state="job.status">{{ states[job.status] }}</span>
      </header>
      <p>
        {{ job.currentStep }}
        <small v-if="job.elapsedSec != null">已用 {{ job.elapsedSec }} 秒</small>
      </p>
      <template v-if="job.totalSteps && job.totalSteps > 0 && job.completedSteps != null">
        <progress
          :aria-label="(job.title || job.jobId) + ' 步骤进度'"
          :value="job.completedSteps"
          :max="job.totalSteps"
        />
        <small>{{ job.completedSteps }} / {{ job.totalSteps }} 步</small>
      </template>
      <p v-if="job.errorSummary" role="alert">{{ job.errorSummary }}</p>
      <footer>
        <button type="button" @click="$emit('openLog', job.jobId)">查看日志</button>
        <button
          v-if="job.canCancel && (job.status === 'queued' || job.status === 'running')"
          type="button"
          @click="$emit('cancel', job.jobId)"
        >
          取消任务
        </button>
      </footer>
    </article>
  </section>
</template>
<style scoped src="./card.css"></style>
<style scoped>
article + article {
  border-top: 1px solid var(--ecos-ai-border);
  padding-top: 0.75rem;
}
progress {
  width: 100%;
  height: 0.5rem;
  accent-color: var(--ecos-ai-accent);
}
footer {
  margin-top: 0.5rem;
}
[data-state='running'] {
  color: var(--ecos-ai-accent);
}
[data-state='succeeded'] {
  color: var(--ecos-ai-success);
}
[data-state='failed'],
[data-state='oom_killed'],
[data-state='timeout'] {
  color: var(--ecos-ai-danger);
}
</style>
