<script setup lang="ts">
import { computed } from 'vue'
import { useRouter } from 'vue-router'
import { useSweepQueueStore } from '@/stores/sweepQueueStore'
import { useProjectHubI18n } from '@/components/project-hub/projectHubI18n'
import { useVersion } from '@/composables/useVersion'
import { useI18n } from '@/i18n'
import { useBackgroundOperationStore } from '@/stores/backgroundOperationStore'

const isMac = /Mac/i.test(navigator.platform)

const props = defineProps<{
  terminalExpanded?: boolean
  activeWorkspaceLabel?: string | null
}>()
const emit = defineEmits<{
  'toggle-terminal': []
  'open-background-tasks': []
  'open-workspace': []
}>()

const { locale, t, toggleLocale } = useI18n()
const { versions } = useVersion()
const background = useBackgroundOperationStore()
const router = useRouter()
const sweepQueue = useSweepQueueStore()
const hubT = useProjectHubI18n()
const guiVersion = computed(() => versions.value?.gui ?? '')
const workspaceLabel = computed(() => props.activeWorkspaceLabel?.trim() ?? '')

function openSweepQueue() {
  const task = sweepQueue.tasks.find(
    ({ status }) => status === 'pending' || status === 'running',
  )
  if (task)
    void router.push({
      path: '/projects',
      query: { projectRoot: task.projectRoot, sweepBatch: task.batchId },
    })
}
</script>

<template>
  <div class="status-bar shell-chrome">
    <div class="status-group">
      <span class="status-text"
        >ECOS Studio{{ guiVersion ? ` v${guiVersion}` : '' }}</span
      >
      <button
        v-if="workspaceLabel"
        class="status-chip status-workspace"
        type="button"
        :title="`${t('shellActiveWorkspace')}: ${workspaceLabel}`"
        :aria-label="`${t('shellActiveWorkspace')}: ${workspaceLabel}`"
        @click="emit('open-workspace')"
      >
        <i class="ri-cpu-line" aria-hidden="true" />
        <span data-user-content class="status-workspace-label">{{ workspaceLabel }}</span>
      </button>
      <button
        v-if="background.activeCount"
        class="status-chip"
        type="button"
        :title="t('shellOpenTasks')"
        @click.stop="emit('open-background-tasks')"
      >
        <span class="shell-live-dot" aria-hidden="true" />
        <span>{{ t('shellActiveJobs', { count: background.activeCount }) }}</span>
      </button>
      <button
        v-if="sweepQueue.activeCount > 0"
        class="status-chip status-sweep tabular-nums"
        type="button"
        :title="hubT('sweepBatches')"
        @click="openSweepQueue"
      >
        {{
          hubT('sweepProgress', {
            done: sweepQueue.progressDone,
            total: sweepQueue.progressTotal,
          })
        }}
      </button>
    </div>
    <div class="status-group status-right">
      <button
        class="status-terminal-toggle status-chip"
        type="button"
        :title="terminalExpanded ? t('hideTerminal') : t('showTerminal')"
        :aria-pressed="terminalExpanded"
        @click="emit('toggle-terminal')"
      >
        <i class="ri-terminal-box-line" aria-hidden="true" />
        <span>{{ t('terminal') }}</span>
        <kbd class="shell-shortcut status-optional">{{ isMac ? '⌘`' : 'Ctrl+`' }}</kbd>
      </button>
      <button
        class="status-chip status-locale-toggle"
        type="button"
        :title="t('switchLanguage')"
        :aria-label="t('switchLanguage')"
        @click="toggleLocale"
      >
        <span :class="{ 'locale-active': locale === 'en' }">EN</span>
        <span aria-hidden="true">/</span>
        <span translate="no" lang="zh-CN" :class="{ 'locale-active': locale === 'zh-CN' }"
          >中文</span
        >
      </button>
    </div>
  </div>
</template>

<style scoped>
.status-bar {
  min-height: var(--status-bar-height);
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 4px 10px;
  padding: 1px 8px;
  border-top: 1px solid var(--border-color);
  color: var(--text-secondary);
  font-size: 11px;
  user-select: none;
}

.status-group {
  display: flex;
  align-items: center;
  gap: 5px;
  min-width: 0;
}

.status-right {
  flex-shrink: 0;
}

.status-text {
  padding-right: 5px;
  white-space: nowrap;
}

.status-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  min-height: 19px;
  padding: 0 6px;
  border-radius: 4px;
  white-space: nowrap;
  cursor: pointer;
}

.status-chip:hover {
  color: var(--text-primary);
  background: var(--hover-bg);
}
.status-chip i {
  font-size: 13px;
}

.status-workspace {
  max-width: min(36vw, 320px);
  color: var(--text-primary);
  background: color-mix(in srgb, var(--accent-soft) 55%, transparent);
}

.status-workspace i {
  flex-shrink: 0;
  color: var(--accent-color);
}

.status-workspace-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.locale-active {
  color: var(--text-primary);
  font-weight: 650;
}

@media (max-width: 640px) {
  .status-bar {
    flex-wrap: wrap;
  }
  .status-bar .status-optional {
    display: none;
  }
}
</style>
