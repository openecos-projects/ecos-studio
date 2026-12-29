<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router'
import { useI18n } from '@/i18n'
import { isActiveWorkspaceRoute } from '@/utils/workspaceNavigation'

const props = defineProps<{
  workspaceOpen: boolean
  workspaceName?: string | null
  activeCount: number
  resourcesNeedAttention: boolean
}>()
const emit = defineEmits<{
  'open-workspace': []
  'open-doctor': []
  'open-shortcuts': []
  'open-storage': []
}>()

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const primaryItems = [
  { path: '/', label: 'shellDashboard', icon: 'ri-home-5-line' },
  { path: '/projects', label: 'shellProjects', icon: 'ri-folder-chart-line' },
  { path: '/workspace/home', label: 'shellActiveWorkspace', icon: 'ri-cpu-line' },
  { path: '/area-estimate', label: 'shellAreaEstimate', icon: 'ri-ruler-2-line' },
] as const
const secondaryItems = [
  { path: '/tools', label: 'shellResourcesPdk', icon: 'ri-tools-line' },
  { path: '/mpc', label: 'shellMpcTemplates', icon: 'ri-layout-grid-line' },
] as const

function isCurrent(path: string): boolean {
  if (path === '/workspace/home') return isActiveWorkspaceRoute(route.path)
  return (
    route.path === path || (path === '/projects' && route.path === '/workspace/projects')
  )
}

function isRetainedWorkspaceItem(path: string): boolean {
  return path === '/workspace/home' && props.workspaceOpen && !isCurrent(path)
}

function itemTitle(item: (typeof primaryItems)[number]): string {
  if (item.path === '/workspace/home') {
    if (!props.workspaceOpen) return t('shellNoWorkspace')
    const workspaceName = props.workspaceName?.trim()
    return workspaceName ? `${t(item.label)}: ${workspaceName}` : t(item.label)
  }
  return t(item.label)
}

function navigate(path: string): void {
  if (path === '/workspace/home') emit('open-workspace')
  else void router.push(path)
}
</script>

<template>
  <nav class="activity-rail shell-chrome" :aria-label="t('shellGlobalNavigation')">
    <div class="rail-group" data-rail-group="primary">
      <span v-for="item in primaryItems" :key="item.path" :title="itemTitle(item)">
        <button
          type="button"
          :class="{ 'has-retained-workspace': isRetainedWorkspaceItem(item.path) }"
          :title="itemTitle(item)"
          :aria-label="t(item.label)"
          :aria-description="
            item.path === '/workspace/home' && !workspaceOpen
              ? t('shellNoWorkspace')
              : undefined
          "
          :aria-current="isCurrent(item.path) ? 'page' : undefined"
          :disabled="item.path === '/workspace/home' && !workspaceOpen"
          @click="navigate(item.path)"
        >
          <i :class="item.icon" aria-hidden="true" />
          <span
            v-if="item.path === '/workspace/home' && activeCount"
            class="rail-dot shell-live-dot"
            role="img"
            :aria-label="t('shellActiveJobs', { count: activeCount })"
          />
        </button>
      </span>
    </div>
    <div class="rail-group" data-rail-group="secondary">
      <button
        v-for="item in secondaryItems"
        :key="item.path"
        type="button"
        :title="t(item.label)"
        :aria-label="t(item.label)"
        :aria-current="isCurrent(item.path) ? 'page' : undefined"
        @click="navigate(item.path)"
      >
        <i :class="item.icon" aria-hidden="true" />
        <span
          v-if="item.path === '/tools' && resourcesNeedAttention"
          class="rail-dot rail-warning"
          role="img"
          :aria-label="t('shellResourcesAttention')"
        />
      </button>
      <div class="rail-divider" aria-hidden="true" />
      <button
        type="button"
        :title="t('shellDoctor')"
        :aria-label="t('shellDoctor')"
        @click="emit('open-doctor')"
      >
        <i class="ri-stethoscope-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        :title="t('shellShortcuts') + ' (?)'"
        :aria-label="t('shellShortcuts')"
        @click="emit('open-shortcuts')"
      >
        <i class="ri-keyboard-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        :title="t('shellLocalStorage')"
        :aria-label="t('shellLocalStorage')"
        @click="emit('open-storage')"
      >
        <i class="ri-hard-drive-2-line" aria-hidden="true" />
      </button>
    </div>
  </nav>
</template>

<style scoped>
.activity-rail {
  display: flex;
  flex: 0 0 52px;
  flex-direction: column;
  justify-content: space-between;
  overflow-y: auto;
  border-right: 1px solid var(--border-color);
  color: var(--text-secondary);
}

.rail-group {
  display: grid;
  gap: 4px;
  padding: 7px 5px;
}

.rail-divider {
  height: 1px;
  margin: 2px 5px;
  background: var(--border-color);
}

.activity-rail button {
  position: relative;
  display: grid;
  place-items: center;
  width: 41px;
  height: 40px;
  border-radius: 6px;
  font-size: 19px;
}

.activity-rail button:enabled {
  cursor: pointer;
}

.activity-rail button:enabled:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}

.activity-rail button[aria-current='page'] {
  background: var(--accent-soft);
  color: var(--accent-ink);
}

.activity-rail button[aria-current='page']::before {
  content: '';
  position: absolute;
  left: -5px;
  width: 3px;
  height: 22px;
  border-radius: 0 4px 4px 0;
  background: var(--accent-color);
}

.activity-rail button.has-retained-workspace {
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
  color: var(--accent-color);
}

.activity-rail button.has-retained-workspace::before {
  content: '';
  position: absolute;
  left: -5px;
  width: 3px;
  height: 8px;
  border-radius: 0 4px 4px 0;
  background: var(--accent-color);
  opacity: 0.85;
}

.activity-rail button:disabled i {
  opacity: 0.4;
}

.rail-dot {
  position: absolute;
  top: 6px;
  right: 7px;
}

.rail-warning {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--warn-color);
}
</style>
