<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { getCurrentInstance, inject } from 'vue'
import { getActivePinia } from 'pinia'
import { routerKey, type LocationQueryValue } from 'vue-router'
import { normalizeLocalPath, type PpaSummary } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import PpaSummaryView from '@/views/area/PpaSummaryView.vue'
import { optimizationPrompt } from '@/views/area/quickPpa'

defineProps<{ estimate: PpaSummary; disabled?: boolean }>()
defineEmits<{ prompt: [text: string] }>()

const injectedRouter = inject(routerKey, null)
const instance = getCurrentInstance()

function queryString(value: LocationQueryValue | LocationQueryValue[] | undefined) {
  const raw = Array.isArray(value) ? value[0] : value
  return typeof raw === 'string' && raw.trim() ? raw.trim() : undefined
}

function openFullEstimate() {
  const router =
    injectedRouter ??
    (instance?.proxy as { $router?: typeof injectedRouter } | null)?.$router
  if (!router) return

  const route = router.currentRoute?.value
  const routeQuery = route?.query ?? {}
  const activeContext = getActivePinia()
    ? useCopilotStore().status?.activeContext
    : undefined

  const routeProjectRoot = queryString(routeQuery.projectRoot)
  const hasActiveWorkspace = Boolean(activeContext?.workspacePath)
  const projectRoot = hasActiveWorkspace
    ? activeContext?.projectRoot || undefined
    : routeProjectRoot
  const workspacePath = hasActiveWorkspace
    ? activeContext?.workspacePath || undefined
    : queryString(routeQuery.workspacePath)
  const workspaceId = hasActiveWorkspace
    ? activeContext?.workspaceId || undefined
    : queryString(routeQuery.workspaceId)
  const projectName =
    projectRoot &&
    (!hasActiveWorkspace ||
      (routeProjectRoot &&
        normalizeLocalPath(projectRoot) === normalizeLocalPath(routeProjectRoot)))
      ? queryString(routeQuery.projectName)
      : undefined
  const fromProjects =
    route?.path === '/projects' ||
    route?.path === '/workspace/projects' ||
    queryString(routeQuery.from) === 'projects'

  const query: Record<string, string> = {
    ...(fromProjects && projectRoot ? { from: 'projects' } : {}),
    ...(projectRoot ? { projectRoot } : {}),
    ...(projectName ? { projectName } : {}),
    ...(workspacePath ? { workspacePath } : {}),
    ...(workspaceId ? { workspaceId } : {}),
  }

  void router.push(
    Object.keys(query).length ? { path: '/area-estimate', query } : '/area-estimate',
  )
}
</script>
<template>
  <section class="card" :aria-label="ui('Copilot PPA 评估')">
    <strong>{{ ui('快速 PPA 评估 · 项目 RTL') }}</strong>
    <PpaSummaryView :estimate="estimate" />
    <div>
      <button
        type="button"
        :disabled="disabled"
        @click="$emit('prompt', optimizationPrompt(estimate))"
      >
        {{ ui('优化关键路径') }}
      </button>
      <button
        v-if="estimate.expected != null"
        type="button"
        :disabled="disabled"
        @click="
          $emit(
            'prompt',
            ui('请推演评估') +
              ' ' +
              estimate.snapshotId +
              ' ' +
              ui('在高拥塞条件下的频率范围。'),
          )
        "
      >
        {{ ui('推演高拥塞') }}
      </button>
      <button type="button" @click="openFullEstimate">{{ ui('完整评估') }}</button>
    </div>
  </section>
</template>
<style scoped>
.card {
  display: grid;
  gap: 10px;
  padding: 12px;
  border-radius: 8px;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
}
button {
  font-size: 12px;
  color: var(--accent-ink);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  margin: 2px;
  padding: 5px 9px;
  cursor: pointer;
  border-radius: 6px;
}
button:disabled {
  opacity: 0.55;
}
</style>
