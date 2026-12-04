<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import type { DashboardResume } from './dashboardModel'

const props = defineProps<{ resume: DashboardResume | null; busy?: boolean }>()
const emit = defineEmits<{
  'open-workspace': [project: Project]
  'open-projects': []
  'new-backend': []
  'open-frontend': []
}>()
const { t } = useI18n()
const workspace = computed(() => props.resume?.project)
const frequency = computed(
  () => workspace.value?.frequencyTarget ?? workspace.value?.frequency,
)
</script>

<template>
  <section
    class="dashboard-hero tech-card wafer-grid-surface"
    aria-labelledby="dashboard-hero-title"
  >
    <div class="hero-content">
      <template v-if="resume && workspace">
        <p class="hero-eyebrow font-mono-tech">
          <span
            v-if="resume.kind === 'running'"
            class="shell-live-dot"
            aria-hidden="true"
          />
          {{
            t(resume.kind === 'running' ? 'dashboardFlowRunning' : 'dashboardContinue')
          }}
        </p>
        <h2 id="dashboard-hero-title" :title="workspace.path">{{ workspace.name }}</h2>
        <div class="dashboard-telemetry">
          <span class="dashboard-chip">{{
            t(
              workspace.designTool === 'frontend'
                ? 'dashboardFrontend'
                : 'dashboardBackend',
            )
          }}</span>
          <span v-if="workspace.pdk" class="dashboard-chip font-mono-tech">{{
            t('dashboardPdkValue', { value: workspace.pdk })
          }}</span>
          <span v-if="workspace.topModule" class="dashboard-chip font-mono-tech">{{
            t('dashboardTopValue', { value: workspace.topModule })
          }}</span>
          <span v-if="frequency != null" class="dashboard-chip font-mono-tech">{{
            t('dashboardFrequencyValue', { value: frequency })
          }}</span>
          <span v-if="workspace.totalSteps" class="dashboard-chip font-mono-tech">{{
            t('dashboardStepsValue', {
              done: workspace.completedSteps ?? 0,
              total: workspace.totalSteps,
            })
          }}</span>
          <span
            v-if="resume.kind === 'running' && resume.stepLabel"
            class="dashboard-chip font-mono-tech"
            >{{ resume.stepLabel }}</span
          >
        </div>
        <div class="dashboard-actions">
          <button
            class="dashboard-button dashboard-button--primary"
            type="button"
            :disabled="busy"
            @click="emit('open-workspace', workspace)"
          >
            <i
              :class="resume.kind === 'running' ? 'ri-pulse-line' : 'ri-arrow-right-line'"
              aria-hidden="true"
            />
            {{
              t(
                resume.kind === 'running'
                  ? 'dashboardViewRunningFlow'
                  : 'dashboardResumeWorkspace',
              )
            }}
          </button>
          <button class="dashboard-button" type="button" @click="emit('open-projects')">
            {{ t('shellProjectHub') }}
          </button>
        </div>
      </template>
      <template v-else>
        <h2 id="dashboard-hero-title">{{ t('dashboardFirstRunTitle') }}</h2>
        <p class="hero-description">{{ t('dashboardFirstRunDescription') }}</p>
        <div class="dashboard-actions">
          <button
            class="dashboard-button dashboard-button--primary"
            type="button"
            @click="emit('new-backend')"
          >
            <i class="ri-add-line" aria-hidden="true" />{{ t('shellNewBackend') }}
          </button>
          <button class="dashboard-button" type="button" @click="emit('open-frontend')">
            {{ t('dashboardFrontendRtl') }}
          </button>
          <button class="dashboard-button" type="button" @click="emit('open-projects')">
            {{ t('shellOpenProjectHub') }}
          </button>
        </div>
      </template>
    </div>
    <i class="ri-cpu-line hero-watermark" aria-hidden="true" />
  </section>
</template>

<style scoped>
.dashboard-hero {
  position: relative;
  isolation: isolate;
  overflow: hidden;
  border-radius: 10px;
  border-left: 3px solid var(--accent-color);
  box-shadow: var(--glow-accent);
}

.dashboard-hero::before {
  content: '';
  position: absolute;
  inset: 0;
  z-index: -1;
  background: radial-gradient(ellipse at 86% 18%, var(--accent-soft), transparent 64%);
}

.hero-content {
  display: grid;
  gap: 12px;
  padding: clamp(16px, 3vw, 29px);
}

.hero-content h2 {
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: clamp(23px, 3vw, 34px);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.14;
}

.hero-eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--accent-color);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}

.hero-description {
  color: var(--text-secondary);
  font-size: 13px;
}

.hero-watermark {
  position: absolute;
  top: 50%;
  right: 4%;
  z-index: -1;
  color: var(--accent-color);
  opacity: 0.13;
  font-size: clamp(80px, 13vw, 170px);
  transform: translateY(-50%);
}
</style>
