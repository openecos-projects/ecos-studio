<script setup lang="ts">
import { computed, ref } from 'vue'
import { useI18n } from '@/i18n'
import type { Project } from '@/types'
import {
  filterDashboardProjects,
  type DashboardFilter,
  type DashboardProjectAction,
  type DashboardStatusTone,
} from './dashboardModel'

const props = defineProps<{
  projects: readonly Project[]
  runningPaths: ReadonlySet<string>
  busy?: boolean
}>()
const emit = defineEmits<{
  'open-projects': []
  'open-workspace': [project: Project, action: DashboardProjectAction]
}>()
const { t } = useI18n()
const query = ref('')
const filter = ref<DashboardFilter>('all')
const filterLabels = {
  all: 'dashboardAll',
  running: 'dashboardRunning',
  issues: 'dashboardIssues',
  completed: 'dashboardCompleted',
  backend: 'dashboardBackend',
  frontend: 'dashboardFrontend',
} as const satisfies Record<DashboardFilter, string>
const statusLabels = {
  running: 'dashboardRunning',
  error: 'dashboardIssue',
  completed: 'dashboardCompleted',
  idle: 'dashboardIdle',
  unavailable: 'dashboardUnavailable',
} as const satisfies Record<DashboardStatusTone, string>
const actionLabels = {
  view_running: 'dashboardViewRunning',
  debug_failed: 'dashboardDebug',
  open: 'dashboardOpen',
} as const satisfies Record<DashboardProjectAction, string>

const filters = Object.keys(filterLabels) as DashboardFilter[]
const rows = computed(() =>
  filterDashboardProjects(props.projects, {
    query: query.value,
    filter: filter.value,
    runningPaths: props.runningPaths,
  }),
)
</script>

<template>
  <section class="tech-card project-table" aria-labelledby="recent-workspaces-heading">
    <header class="dashboard-heading-row">
      <h2 id="recent-workspaces-heading">{{ t('dashboardRecent') }}</h2>
      <button class="dashboard-button" type="button" @click="emit('open-projects')">
        {{ t('dashboardManageProjects')
        }}<i class="ri-arrow-right-up-line" aria-hidden="true" />
      </button>
    </header>
    <div class="dashboard-heading-row project-table-toolbar">
      <label class="project-search">
        <i class="ri-search-line" aria-hidden="true" />
        <input
          v-model="query"
          type="search"
          :aria-label="t('dashboardSearchProjects')"
          :placeholder="t('dashboardSearchProjects')"
        />
      </label>
      <div
        class="dashboard-actions"
        role="group"
        :aria-label="t('dashboardProjectFilters')"
      >
        <button
          v-for="item in filters"
          :key="item"
          type="button"
          class="filter-pill"
          :aria-pressed="filter === item"
          @click="filter = item"
        >
          {{ t(filterLabels[item]) }}
        </button>
      </div>
    </div>
    <div v-if="rows.length" class="project-table-scroll">
      <table>
        <thead>
          <tr>
            <th scope="col">{{ t('shellGroupWorkspace') }}</th>
            <th scope="col">{{ t('dashboardPdk') }}</th>
            <th scope="col">{{ t('dashboardTop') }}</th>
            <th scope="col">{{ t('dashboardFrequency') }}</th>
            <th scope="col">{{ t('dashboardProgress') }}</th>
            <th scope="col">
              <span class="sr-only">{{ t('dashboardAction') }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ project, statusTone, action } in rows" :key="project.path">
            <th scope="row">
              <span class="project-identity" :title="project.path">
                <span class="project-name">{{ project.name }}</span>
                <span class="dashboard-chip">{{
                  t(
                    project.designTool === 'frontend'
                      ? 'dashboardFrontend'
                      : 'dashboardBackend',
                  )
                }}</span>
              </span>
            </th>
            <td class="font-mono-tech">{{ project.pdk || '—' }}</td>
            <td class="font-mono-tech">{{ project.topModule || '—' }}</td>
            <td class="font-mono-tech">
              {{ project.frequencyTarget ?? project.frequency ?? '—' }}
            </td>
            <td>
              <span class="dashboard-chip row-status" :data-tone="statusTone">
                <span
                  v-if="statusTone === 'running'"
                  class="shell-live-dot"
                  aria-hidden="true"
                />
                <span
                  class="font-mono-tech"
                  v-if="project.totalSteps && statusTone !== 'unavailable'"
                  >{{ project.completedSteps ?? 0 }}/{{ project.totalSteps }}</span
                >
                {{ t(statusLabels[statusTone]) }}
              </span>
            </td>
            <td class="project-action">
              <button
                type="button"
                class="dashboard-button"
                :title="project.path"
                :disabled="busy || statusTone === 'unavailable'"
                @click="emit('open-workspace', project, action)"
              >
                {{
                  t(
                    statusTone === 'unavailable'
                      ? 'dashboardUnavailable'
                      : actionLabels[action],
                  )
                }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="project-empty" role="status">{{ t('dashboardNoMatches') }}</p>
  </section>
</template>

<style scoped>
.project-table {
  min-width: 0;
  overflow: hidden;
  border-radius: 14px;
}
.project-table h2 {
  font-size: 14px;
  font-weight: 650;
}
.project-table header,
.project-table-toolbar {
  padding: 8px 12px;
}
.project-table-toolbar {
  padding-top: 0;
  justify-content: flex-start;
}

.project-search {
  display: flex;
  flex: 0 1 240px;
  align-items: center;
  gap: 6px;
  padding: 4px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  color: var(--text-secondary);
  background: var(--bg-primary);
  font-size: 12px;
}

.project-search:focus-within {
  border-color: var(--accent-color);
}
.project-search input {
  min-width: 0;
  width: 100%;
  outline: none;
  color: var(--text-primary);
}

.filter-pill {
  padding: 3px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 20px;
  color: var(--text-secondary);
  font-size: 11px;
  cursor: pointer;
}

.filter-pill:hover,
.filter-pill[aria-pressed='true'] {
  border-color: var(--border-strong);
  background: var(--accent-soft);
  color: var(--text-primary);
}

.project-table-scroll {
  overflow-x: auto;
}
.project-table table {
  width: 100%;
  text-align: left;
  font-size: 12px;
}
.project-table th,
.project-table td {
  border-top: 1px solid var(--border-subtle);
  padding: 7px 12px;
}
.project-table thead {
  background: var(--bg-sidebar);
  color: var(--text-secondary);
  font-size: 11px;
}
.project-table tbody tr:hover {
  background: var(--hover-bg);
}
.project-identity {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
}
.project-name {
  max-width: min(230px, 24vw);
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 650;
}
.project-action {
  text-align: right;
  white-space: nowrap;
}
.row-status[data-tone='running'],
.row-status[data-tone='completed'] {
  color: var(--success-color);
}
.row-status[data-tone='error'] {
  color: var(--error-color);
}
.project-empty {
  padding: 12px;
  color: var(--text-secondary);
  font-size: 12px;
}
</style>
