<script setup lang="ts">
import { formatFrequencyMhz } from '@/utils/formatFrequencyMhz'
import { computed } from 'vue'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import DashboardProgress from './DashboardProgress.vue'
import {
  dashboardPathName,
  type DashboardProjectAction,
  type DashboardProjectGroup,
} from './dashboardModel'

const props = defineProps<{
  groups: readonly DashboardProjectGroup[]
  totalProjects: number
  busy?: boolean
}>()
const emit = defineEmits<{
  'open-workspace': [project: Project, action: DashboardProjectAction]
  'open-project': [projectRoot: string]
  'open-projects': []
}>()
const { t, locale } = useI18n()
const cards = computed(() =>
  props.groups.slice(0, 6).map((group) => ({
    group,
    key: group.projectRoot ? `project:${group.id}` : `workspace:${group.id}`,
    status: projectStatus(group),
    specs: workspaceSpecs(group),
    summary: workspaceSummary(group),
  })),
)

function projectStatus(group: DashboardProjectGroup) {
  switch (group.statusTone) {
    case 'running':
      return { icon: 'ri-loader-4-line', label: t('dashboardRunning'), tone: 'running' }
    case 'completed':
      return {
        icon: 'ri-checkbox-circle-fill',
        label: t('dashboardCompleted'),
        tone: 'completed',
      }
    case 'error':
      return group.primaryWorkspace.status === 'warning'
        ? { icon: 'ri-error-warning-fill', label: t('dashboardIssue'), tone: 'warning' }
        : { icon: 'ri-close-circle-fill', label: t('dashboardIssue'), tone: 'error' }
    case 'unavailable':
      return {
        icon: 'ri-folder-warning-line',
        label: t('dashboardUnavailable'),
        tone: 'unavailable',
      }
    default:
      return { icon: 'ri-circle-line', label: t('dashboardIdle'), tone: 'idle' }
  }
}

function workspaceSummary(group: DashboardProjectGroup): string {
  if (group.statusTone === 'unavailable') return t('dashboardUnavailable')
  const count = group.workspaceCount
  const label =
    locale.value === 'zh-CN'
      ? `${count} 个工作区`
      : `${count} ${count === 1 ? 'workspace' : 'workspaces'}`
  const name = group.primaryWorkspace.name
  const prefix = `${group.name}/`
  return `${label} · ${name.startsWith(prefix) ? name.slice(prefix.length) : name}`
}

function workspaceAction(group: DashboardProjectGroup): string {
  if (group.statusTone === 'unavailable') return t('dashboardUnavailable')
  if (group.action === 'view_running') return locale.value === 'zh-CN' ? '查看' : 'View'
  return t(group.action === 'debug_failed' ? 'dashboardDebug' : 'dashboardOpen')
}

function workspaceSpecs(group: DashboardProjectGroup): string {
  return (
    [
      group.pdk,
      group.topModule,
      group.frequency != null
        ? t('dashboardFrequencyValue', { value: formatFrequencyMhz(group.frequency) })
        : null,
    ]
      .filter(Boolean)
      .join(' · ') || dashboardPathName(group.primaryWorkspace.path)
  )
}
</script>

<template>
  <section class="dashboard-recent" aria-labelledby="recent-projects-heading">
    <header class="dashboard-heading-row">
      <div class="dashboard-heading-title">
        <h2 id="recent-projects-heading">
          {{ locale === 'zh-CN' ? '最近项目' : 'Recent Projects' }}
        </h2>
        <span class="dashboard-chip">{{ totalProjects }}</span>
      </div>
      <button class="dashboard-text-button" type="button" @click="emit('open-projects')">
        {{ locale === 'zh-CN' ? '全部项目与对比' : 'All Projects & Comparison' }}
        <i class="ri-arrow-right-line" aria-hidden="true" />
      </button>
    </header>
    <div class="dashboard-project-grid">
      <article
        v-for="{ group, key, status, specs, summary } in cards"
        :key="key"
        class="dashboard-card project-card"
      >
        <div class="dashboard-card-header">
          <h3 class="dashboard-ellipsis" :title="group.name">{{ group.name }}</h3>
          <span class="dashboard-chip">
            {{
              t(
                group.designTool === 'frontend'
                  ? 'dashboardFrontend'
                  : 'dashboardBackend',
              )
            }}
          </span>
          <i
            :class="status.icon"
            :data-tone="status.tone"
            :title="status.label"
            :aria-label="status.label"
            class="dashboard-project-status"
            role="img"
          />
        </div>
        <p class="dashboard-card-meta dashboard-ellipsis font-mono-tech" :title="specs">
          {{ specs }}
        </p>
        <div class="dashboard-workspace-summary">
          <p class="dashboard-ellipsis" :title="summary">
            {{ summary }}
          </p>
          <DashboardProgress
            v-if="group.statusTone !== 'unavailable'"
            :completed="group.completedSteps"
            :total="group.totalSteps"
            :percent="group.progressPercent"
          />
          <p v-if="group.totalRuntime" class="dashboard-ellipsis">
            {{ locale === 'zh-CN' ? '总耗时' : 'Total Runtime' }} {{ group.totalRuntime }}
          </p>
        </div>
        <div class="dashboard-card-actions">
          <button
            type="button"
            class="dashboard-button dashboard-button--primary"
            :title="group.primaryWorkspace.path"
            :disabled="busy || group.statusTone === 'unavailable'"
            @click="emit('open-workspace', group.primaryWorkspace, group.action)"
          >
            {{ workspaceAction(group) }}
          </button>
          <button
            v-if="group.projectRoot"
            type="button"
            class="dashboard-button"
            @click="emit('open-project', group.projectRoot)"
          >
            <i class="ri-folder-chart-line" aria-hidden="true" />
            {{ locale === 'zh-CN' ? '管理' : 'Manage' }}
          </button>
        </div>
      </article>
    </div>
  </section>
</template>
