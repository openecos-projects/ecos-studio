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
  <section class="dashboard-hero tech-card" aria-labelledby="dashboard-hero-title">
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
    <div class="hero-optics" aria-hidden="true">
      <div class="hero-orbit"></div>
      <div class="hero-wafer">
        <div class="hero-die"><i class="ri-cpu-line"></i></div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.dashboard-hero {
  position: relative;
  overflow: hidden;
  min-height: clamp(218px, 27vh, 300px);
  display: grid;
  align-items: center;
  --card-pattern:
    radial-gradient(
      ellipse at 82% 38%,
      color-mix(in srgb, var(--aurora-2) 20%, transparent),
      transparent 66%
    ),
    radial-gradient(
      ellipse at 4% 100%,
      color-mix(in srgb, var(--aurora-1) 14%, transparent),
      transparent 65%
    );
  --card-rim: color-mix(in srgb, var(--accent-secondary) 30%, var(--glass-border));
  background-image: var(--card-pattern);
  box-shadow:
    inset 0 1px var(--specular-top),
    0 12px 36px color-mix(in srgb, var(--bg-void) 14%, transparent),
    0 0 32px rgba(var(--accent-rgb), 0.12);
}

.hero-content {
  position: relative;
  z-index: 1;
  display: grid;
  gap: 14px;
  padding: clamp(20px, 3.5vw, 44px);
}

@media (min-width: 820px) {
  .hero-content {
    max-width: 72%;
  }
}

.hero-content h2 {
  max-width: 100%;
  overflow-wrap: anywhere;
  font-size: clamp(27px, 3.6vw, 52px);
  font-weight: 700;
  letter-spacing: -0.03em;
  line-height: 1.14;
}

.hero-eyebrow {
  display: flex;
  align-items: center;
  gap: 8px;
  color: var(--accent-ink);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.09em;
  text-transform: uppercase;
}

.hero-description {
  color: var(--text-secondary);
  font-size: 13px;
}

.hero-optics {
  position: absolute;
  top: 50%;
  right: clamp(-120px, 3vw, 64px);
  width: clamp(200px, 26vw, 330px);
  aspect-ratio: 1;
  transform: translateY(-50%);
  pointer-events: none;
  opacity: 0.8;
}

.hero-orbit,
.hero-wafer {
  position: absolute;
  border: 1px solid var(--glass-border);
  border-radius: 50%;
}

.hero-orbit {
  inset: 3%;
  transform: rotate(-23deg) scaleX(1.33) scaleY(0.48);
  border-color: color-mix(in srgb, var(--accent-color) 38%, transparent);
  box-shadow: 0 0 25px rgba(var(--accent-rgb), 0.13);
}

.hero-wafer {
  inset: 11%;
  display: grid;
  place-items: center;
  transform: rotate(-22deg) scaleY(0.84);
  border-color: color-mix(in srgb, var(--accent-secondary) 48%, var(--glass-border));
  background:
    repeating-linear-gradient(0deg, var(--glass-border) 0 1px, transparent 1px 15px),
    repeating-linear-gradient(90deg, var(--glass-border) 0 1px, transparent 1px 15px),
    radial-gradient(circle at 18% 15%, var(--accent-soft), transparent 75%),
    conic-gradient(
      from 195deg,
      transparent,
      var(--accent-soft),
      color-mix(in srgb, var(--accent-secondary) 24%, transparent),
      transparent 80%
    );
  box-shadow:
    inset 0 1px var(--specular-top),
    inset 0 0 30px rgba(var(--accent-rgb), 0.18),
    0 0 36px rgba(var(--accent-rgb), 0.14);
}

.hero-die {
  display: grid;
  place-items: center;
  width: 31%;
  aspect-ratio: 1;
  border: 1px solid var(--glass-border);
  border-radius: 14px;
  color: var(--accent-ink);
  background: var(--glass-popover);
  box-shadow:
    inset 0 1px var(--specular-top),
    var(--shadow-card);
  font-size: clamp(25px, 4vw, 52px);
}

@media (max-width: 819px) {
  .hero-optics {
    right: -65px;
    opacity: 0.3;
  }
}
</style>
