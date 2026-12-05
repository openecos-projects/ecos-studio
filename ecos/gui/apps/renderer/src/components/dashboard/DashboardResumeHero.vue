<script setup lang="ts">
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import type { DashboardResume } from './dashboardModel'

defineProps<{ resume: DashboardResume | null; busy?: boolean }>()
const emit = defineEmits<{ 'open-workspace': [project: Project] }>()
const { t, locale } = useI18n()
</script>

<template>
  <section
    v-if="resume"
    class="dashboard-resume"
    aria-labelledby="dashboard-resume-title"
  >
    <div class="dashboard-resume-copy">
      <h2 id="dashboard-resume-title">
        {{ locale === 'zh-CN' ? '继续上次设计' : 'Continue Recent Work' }}
      </h2>
      <div class="dashboard-resume-workspace">
        <strong :title="resume.project.path">{{ resume.project.name }}</strong>
        <span v-if="resume.kind === 'running'" class="dashboard-running">
          <span class="shell-live-dot" aria-hidden="true" />
          {{ t('dashboardFlowRunning') }}
          <span v-if="resume.stepLabel">· {{ resume.stepLabel }}</span>
        </span>
      </div>
    </div>
    <button
      class="dashboard-button dashboard-button--primary"
      type="button"
      :disabled="busy"
      @click="emit('open-workspace', resume.project)"
    >
      {{
        t(
          resume.kind === 'running'
            ? 'dashboardViewRunningFlow'
            : 'dashboardResumeWorkspace',
        )
      }}
      <i class="ri-arrow-right-line" aria-hidden="true" />
    </button>
  </section>
</template>
