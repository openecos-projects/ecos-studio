<template>
  <nav
    class="shell-chrome flex h-full w-[64px] shrink-0 flex-col overflow-y-auto border-r border-(--border-color) py-3"
    :aria-label="w('workspace')"
  >
    <router-link
      v-for="link in links"
      :key="link.id"
      :to="{
        path: '/workspace/home',
        query: workbenchQuery(route.query, link.tab, { analysis: link.analysis }),
      }"
      class="group relative mb-1 flex w-full min-w-0 flex-col items-center justify-center px-1 py-4 transition-all"
      :class="active(link) ? 'text-(--accent-color)' : 'text-(--text-secondary)'"
      :aria-current="active(link) ? 'page' : undefined"
    >
      <span
        v-if="active(link)"
        class="absolute top-2 bottom-2 left-0 w-1 rounded-r-full bg-(--accent-color)"
        aria-hidden="true"
      />
      <i
        :class="link.icon"
        class="mb-1.5 text-xl transition-transform group-hover:-translate-y-0.5"
        aria-hidden="true"
      />
      <span
        class="w-full text-center text-[8px] leading-tight font-bold break-words uppercase"
        >{{ link.label }}</span
      >
    </router-link>
  </nav>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import { useWorkbenchI18n } from './workbench-v2/workbenchV2I18n'
import {
  analysisTabFor,
  workbenchQuery,
  workbenchTabFor,
  type AnalysisTab,
  type WorkbenchTab,
} from './workbench-v2/workbenchNavigation'

const route = useRoute()
const { label, w } = useWorkbenchI18n()
interface Shortcut {
  id: string
  tab: WorkbenchTab
  analysis?: AnalysisTab
  label: string
  icon: string
}
const links = computed<Shortcut[]>(() => [
  {
    id: 'home',
    tab: 'flow',
    label: label('Dashboard', '仪表板'),
    icon: 'ri-dashboard-line',
  },
  {
    id: 'metrics',
    tab: 'analysis',
    analysis: 'overview',
    label: label('Metrics', '指标'),
    icon: 'ri-speed-up-line',
  },
  {
    id: 'trends',
    tab: 'analysis',
    analysis: 'convergence',
    label: w('trends'),
    icon: 'ri-bar-chart-grouped-line',
  },
  {
    id: 'timing',
    tab: 'analysis',
    analysis: 'timing',
    label: w('timing'),
    icon: 'ri-time-line',
  },
  {
    id: 'physical',
    tab: 'analysis',
    analysis: 'physical',
    label: label('Physical', '物理'),
    icon: 'ri-layout-grid-line',
  },
  {
    id: 'verification',
    tab: 'analysis',
    analysis: 'verification',
    label: label('Verification', '验证'),
    icon: 'ri-shield-check-line',
  },
  {
    id: 'power',
    tab: 'analysis',
    analysis: 'power',
    label: label('Power', '功耗'),
    icon: 'ri-flashlight-line',
  },
  { id: 'signoff', tab: 'signoff', label: w('signoff'), icon: 'ri-shield-star-line' },
])
function active(link: Shortcut) {
  return (
    route.path === '/workspace/home' &&
    link.tab === workbenchTabFor(route.query) &&
    (!link.analysis ||
      link.analysis === analysisTabFor(route.query.insight ?? route.query.analysisTab))
  )
}
</script>
