<script setup lang="ts">
import { formatFrequencyMhz } from '@/utils/formatFrequencyMhz'
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed } from 'vue'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import DashboardProgress from './DashboardProgress.vue'
import type { DashboardLiveSnapshot } from './dashboardLiveSnapshot'
import { dashboardProgress, type DashboardResume } from './dashboardModel'

const props = defineProps<{
  resume: DashboardResume | null
  busy?: boolean
  projectName?: string | null
  projectRoot?: string | null
  liveSnapshot?: DashboardLiveSnapshot | null
}>()
const emit = defineEmits<{
  'open-workspace': [project: Project]
  'open-logs': [project: Project]
  'open-analysis': [project: Project]
  'open-project': [projectRoot: string]
}>()
const { t, locale } = useI18n()
const zh = computed(() => locale.value === 'zh-CN')
const secondaryProjectName = computed(() => {
  const name = props.resume?.project.name
  const parent = props.projectName
  return !parent ||
    !name ||
    name === parent ||
    name.startsWith(`${parent}/`) ||
    name.startsWith(`${parent} / `)
    ? undefined
    : parent
})
const running = computed(
  () => props.resume?.kind === 'running' || props.resume?.project.status === 'running',
)
const step = computed(() => {
  const name =
    props.resume?.kind === 'running'
      ? props.resume.stepLabel
      : props.resume?.project.currentStep
  return name && stepTitleFor(name)
})
const failed = computed(() => props.resume?.project.status === 'failed')
const warning = computed(() => props.resume?.project.status === 'warning')
const status = computed(() => {
  if (running.value)
    return { label: t('dashboardRunning'), tone: 'running', step: step.value }
  if (failed.value)
    return {
      label: zh.value ? ui('失败') : ui('Failed'),
      tone: 'error',
      step: step.value,
    }
  if (warning.value)
    return {
      label: zh.value ? ui('警告') : ui('Warning'),
      tone: 'warning',
      step: step.value,
    }
  if (props.resume?.project.status === 'cancelled')
    return { label: t('flowStepCancelled'), tone: 'idle', step: step.value }
  if (props.resume?.project.status === 'success')
    return { label: t('dashboardCompleted'), tone: 'completed' }
  if (props.resume?.project.status === 'in_progress')
    return { label: zh.value ? ui('进行中') : 'In Progress', tone: 'idle' }
  return { label: zh.value ? ui('就绪') : ui('Ready'), tone: 'idle' }
})
const primaryLabel = computed(() => {
  if (running.value) return t('dashboardViewRunningFlow')
  if (failed.value || warning.value) return zh.value ? ui('检查异常') : 'Inspect Failure'
  return zh.value ? ui('继续工作区') : 'Continue Workspace'
})
const kpis = computed(() => {
  const snapshot = props.liveSnapshot
  if (!snapshot) return []
  return [
    { label: 'QoR', value: snapshot.qorScore },
    { label: ui('Setup WNS'), value: snapshot.setupWns },
    { label: 'DRC', value: snapshot.drcCount },
    { label: zh.value ? ui('检查清单') : ui('Checklist'), value: snapshot.checklist },
  ].filter(({ value }) => value != null && value !== '')
})
</script>

<template>
  <section
    v-if="resume"
    class="dashboard-card dashboard-resume"
    aria-labelledby="dashboard-resume-title"
  >
    <header class="dashboard-card-header">
      <span class="dashboard-eyebrow">
        {{
          running
            ? zh
              ? '正在运行'
              : 'Flow Running'
            : zh
              ? '当前焦点项目'
              : 'Active Focus'
        }}
      </span>
      <span class="dashboard-chip">
        {{
          t(
            resume.project.designTool === 'frontend'
              ? 'dashboardFrontend'
              : 'dashboardBackend',
          )
        }}
      </span>
      <span class="dashboard-chip dashboard-focus-status" :data-tone="status.tone">
        <span v-if="running" class="shell-live-dot" aria-hidden="true" />
        <span class="dashboard-ellipsis" :title="status.step || undefined">
          {{ status.label }}<template v-if="status.step"> · {{ status.step }}</template>
        </span>
      </span>
    </header>

    <div class="dashboard-focus-identity">
      <h2
        data-user-content
        id="dashboard-resume-title"
        class="dashboard-ellipsis"
        :title="resume.project.path"
      >
        {{ resume.project.name }}
      </h2>
      <span
        v-if="secondaryProjectName"
        class="dashboard-chip dashboard-ellipsis"
        :title="projectRoot || secondaryProjectName"
      >
        {{ secondaryProjectName }}
      </span>
    </div>

    <ul class="dashboard-specs">
      <li v-if="resume.project.pdk" class="dashboard-chip">
        {{ t('dashboardPdkValue', { value: resume.project.pdk }) }}
      </li>
      <li v-if="resume.project.topModule" class="dashboard-chip">
        {{ t('dashboardTopValue', { value: resume.project.topModule }) }}
      </li>
      <li
        v-if="(resume.project.frequencyTarget ?? resume.project.frequency) != null"
        class="dashboard-chip"
      >
        {{
          t('dashboardFrequencyValue', {
            value: formatFrequencyMhz(
              resume.project.frequencyTarget ?? resume.project.frequency ?? '',
            ),
          })
        }}
      </li>
      <li v-if="resume.project.totalRuntime" class="dashboard-chip">
        {{ zh ? '总耗时' : 'Total Runtime' }} {{ resume.project.totalRuntime }}
      </li>
    </ul>

    <DashboardProgress
      :completed="resume.project.completedSteps"
      :total="resume.project.totalSteps"
      :percent="
        dashboardProgress(resume.project.completedSteps, resume.project.totalSteps)
      "
    />

    <div v-if="liveSnapshot?.thumbnailUrl || kpis.length" class="dashboard-live-snapshot">
      <img
        v-if="liveSnapshot?.thumbnailUrl"
        :src="liveSnapshot.thumbnailUrl"
        :alt="zh ? '版图预览' : 'Layout preview'"
        width="56"
        height="56"
      />
      <dl v-if="kpis.length" class="dashboard-kpis">
        <div v-for="{ label, value } in kpis" :key="label">
          <dt>{{ label }}</dt>
          <dd>{{ value }}</dd>
        </div>
      </dl>
    </div>

    <footer class="dashboard-card-actions dashboard-focus-actions">
      <button
        class="dashboard-button dashboard-button--primary"
        type="button"
        :disabled="busy"
        @click="emit('open-workspace', resume.project)"
      >
        {{ primaryLabel }}
        <i class="ri-arrow-right-line" aria-hidden="true" />
      </button>
      <button
        class="dashboard-button"
        type="button"
        :disabled="busy"
        @click="emit('open-logs', resume.project)"
      >
        <i class="ri-terminal-box-line" aria-hidden="true" />
        {{ zh ? '日志' : 'Logs' }}
      </button>
      <button
        v-if="resume.project.designTool !== 'frontend'"
        class="dashboard-button"
        type="button"
        :disabled="busy"
        @click="emit('open-analysis', resume.project)"
      >
        <i class="ri-bar-chart-grouped-line" aria-hidden="true" />
        {{ zh ? '工程分析' : 'Analysis' }}
      </button>
      <button
        v-if="projectRoot"
        class="dashboard-button"
        type="button"
        @click="emit('open-project', projectRoot)"
      >
        <i class="ri-folder-chart-line" aria-hidden="true" />
        {{ zh ? '项目对比' : 'Project Hub' }}
      </button>
    </footer>
  </section>
</template>
