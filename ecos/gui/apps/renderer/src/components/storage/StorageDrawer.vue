<template>
  <Teleport to="body">
    <dialog
      ref="dialog"
      class="storage-dialog"
      :aria-label="copy.title"
      @cancel.prevent="emit('close')"
      @click.self="emit('close')"
    >
      <aside v-if="open" class="storage-drawer surface-popover">
        <header class="drawer-header">
          <h2>{{ copy.title }}</h2>
          <button
            class="drawer-button"
            type="button"
            :aria-label="copy.close"
            @click="emit('close')"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </header>
        <div class="drawer-body">
          <section class="storage-hero tech-card" :aria-busy="loading">
            <div class="hero-header">
              <div>
                <p class="muted">{{ copy.total }}</p>
                <p class="hero-value font-mono-tech tabular-nums">
                  {{ snapshot ? formatBytes(snapshot.totalBytes) : '—' }}
                </p>
              </div>
              <button
                class="drawer-button"
                type="button"
                :disabled="loading"
                @click="refresh"
              >
                <i class="ri-refresh-line" aria-hidden="true"></i>
                {{ copy.refresh }}
              </button>
            </div>
            <template v-if="snapshot && breakdown">
              <div class="storage-track" aria-hidden="true">
                <span
                  class="project-share"
                  :style="{ width: breakdown.projects + '%' }"
                ></span>
                <span
                  class="resource-share"
                  :style="{ width: breakdown.resources + '%' }"
                ></span>
                <span
                  v-if="snapshot.sharedDataBytes !== undefined"
                  class="shared-share"
                  :style="{
                    width:
                      storageShare(snapshot.sharedDataBytes, snapshot.totalBytes) + '%',
                  }"
                ></span>
              </div>
              <dl class="storage-legend">
                <div>
                  <dt>
                    <span class="legend-dot project-share"></span>{{ copy.projects }}
                  </dt>
                  <dd class="font-mono-tech tabular-nums">
                    {{ formatBytes(snapshot.totalProjectBytes) }}
                  </dd>
                </div>
                <div v-if="snapshot.resourceCacheBytes !== null">
                  <dt>
                    <span class="legend-dot resource-share"></span>{{ copy.resources }}
                  </dt>
                  <dd class="font-mono-tech tabular-nums">
                    {{ formatBytes(snapshot.resourceCacheBytes) }}
                  </dd>
                </div>
                <div v-if="snapshot.sharedDataBytes !== undefined">
                  <dt><span class="legend-dot shared-share"></span>{{ copy.shared }}</dt>
                  <dd class="font-mono-tech tabular-nums">
                    {{ formatBytes(snapshot.sharedDataBytes) }}
                  </dd>
                </div>
              </dl>
            </template>
          </section>

          <p v-if="loading" role="status" class="muted">{{ copy.loading }}</p>
          <p v-if="scanFailed" role="alert" class="notice">{{ copy.failed }}</p>
          <p v-if="folderFailed" role="alert" class="notice">{{ copy.folderFailed }}</p>
          <p v-if="snapshot?.truncated" role="status" class="notice">
            {{ copy.partial }}
          </p>
          <p v-if="snapshot && !projects.length" class="muted">{{ copy.empty }}</p>

          <details
            v-for="project in projects"
            :key="project.projectRoot"
            class="storage-project tech-card"
          >
            <summary :title="project.projectRoot">
              <span data-user-content class="storage-name">{{ project.name }}</span>
              <span class="font-mono-tech tabular-nums">{{
                formatBytes(project.totalBytes)
              }}</span>
            </summary>
            <div class="project-content">
              <div class="project-actions">
                <button
                  class="drawer-button"
                  type="button"
                  @click="openFolder(project.projectRoot)"
                >
                  <i class="ri-folder-open-line" aria-hidden="true"></i>
                  {{ copy.openFolder }}
                </button>
                <button
                  class="drawer-button"
                  type="button"
                  @click="emit('open-project', project.projectRoot)"
                >
                  {{ copy.openProject }}
                  <i class="ri-arrow-right-up-line" aria-hidden="true"></i>
                </button>
              </div>
              <p v-if="!project.workspaces.length" class="muted">
                {{ copy.noWorkspaces }}
              </p>
              <ul v-else class="workspace-list">
                <li v-for="workspace in project.workspaces" :key="workspace.workspaceId">
                  <div class="workspace-line">
                    <span
                      data-user-content
                      class="storage-name"
                      :title="workspace.path"
                      >{{ workspace.name }}</span
                    >
                    <span class="font-mono-tech tabular-nums">{{
                      formatBytes(workspace.sizeBytes)
                    }}</span>
                    <button
                      v-if="workspace.exists"
                      class="drawer-button folder-icon"
                      type="button"
                      :aria-label="`${copy.openFolder} · ${workspace.name}`"
                      :title="copy.openFolder"
                      @click="openFolder(workspace.path)"
                    >
                      <i class="ri-folder-open-line" aria-hidden="true"></i>
                    </button>
                  </div>
                  <div class="workspace-badges">
                    <span v-if="workspace.isBaseline" class="storage-badge"
                      >⭐ {{ copy.baseline }}</span
                    >
                    <span v-if="workspace.pinned" class="storage-badge"
                      >🔒 {{ copy.locked }}</span
                    >
                    <span v-if="!workspace.exists" class="storage-badge">{{
                      copy.missing
                    }}</span>
                    <span
                      v-if="!snapshot?.truncated && isCleanableWorkspace(workspace)"
                      class="storage-badge"
                    >
                      {{ copy.cleanupCandidate }}
                    </span>
                  </div>
                  <div class="storage-track workspace-track" aria-hidden="true">
                    <span
                      class="project-share"
                      :style="{
                        width:
                          storageShare(workspace.sizeBytes, project.totalBytes) + '%',
                      }"
                    ></span>
                  </div>
                </li>
              </ul>
            </div>
          </details>

          <p class="notice safety-note">
            <i class="ri-shield-check-line" aria-hidden="true"></i>{{ copy.safety }}
          </p>
        </div>
      </aside>
    </dialog>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { StudioStorageSnapshot } from '@ecos-studio/shared'
import { studioStorageApi } from '@/api/studioStorage'
import { useStorageI18n } from './storageI18n'
import {
  formatBytes,
  isCleanableWorkspace,
  sortStorageProjects,
  storageBreakdown,
  storageShare,
} from './storageModel'

const props = defineProps<{ open: boolean; projectRoots: readonly string[] }>()
const emit = defineEmits<{ close: []; 'open-project': [projectRoot: string] }>()
const copy = useStorageI18n()
const dialog = ref<HTMLDialogElement>()
const snapshot = ref<StudioStorageSnapshot>()
const loading = ref(false)
const scanFailed = ref(false)
const folderFailed = ref(false)
const projects = computed(() => sortStorageProjects(snapshot.value?.projects ?? []))
const breakdown = computed(() => snapshot.value && storageBreakdown(snapshot.value))
let scanRevision = 0
let previousScan = Promise.resolve()
let folderRevision = 0

function refresh() {
  const revision = ++scanRevision
  const roots = [...props.projectRoots]
  loading.value = true
  scanFailed.value = false
  folderFailed.value = false
  previousScan = previousScan.then(async () => {
    if (revision !== scanRevision) return
    try {
      const result = await studioStorageApi.inspect(roots)
      if (revision === scanRevision) snapshot.value = result
    } catch {
      if (revision === scanRevision) scanFailed.value = true
    } finally {
      if (revision === scanRevision) loading.value = false
    }
  })
}

async function openFolder(path: string) {
  const revision = ++folderRevision
  folderFailed.value = false
  const opened = await studioStorageApi.openInFolder(path).catch(() => false)
  if (revision === folderRevision && props.open) folderFailed.value = !opened
}

watch(
  [dialog, () => props.open],
  ([element, open]) => {
    if (open && element && !element.open) element.showModal()
    else if (!open && element?.open) element.close()
  },
  { flush: 'post' },
)

watch(
  () => [props.open, ...props.projectRoots],
  () => {
    snapshot.value = undefined
    folderRevision++
    if (props.open) refresh()
    else {
      scanRevision++
      loading.value = false
    }
  },
  { immediate: true },
)
</script>

<style scoped>
.storage-dialog {
  position: fixed;
  inset: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  margin: 0;
  border: 0;
  background: transparent;
  color: var(--text-primary);
}

.storage-dialog::backdrop {
  background: color-mix(in srgb, var(--bg-void) 45%, transparent);
}

.storage-drawer {
  display: flex;
  flex-direction: column;
  height: 100%;
  width: min(540px, 100%);
  margin-left: auto;
  border-radius: 8px 0 0 8px;
}

.drawer-header,
.hero-header,
.workspace-line {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.drawer-header {
  padding: 16px 22px;
  border-bottom: 1px solid var(--border-subtle);
}

.drawer-header h2 {
  font-size: 1.125rem;
  font-weight: 650;
}

.drawer-body {
  display: grid;
  align-content: start;
  gap: 12px;
  min-height: 0;
  overflow: auto;
  padding: 20px 22px;
}

.storage-hero,
.storage-project {
  border: 1px solid var(--border-subtle);
  border-radius: 12px;
}

.storage-hero {
  padding: 16px;
}

.hero-value {
  font-size: 2rem;
  line-height: 1.25;
  font-weight: 700;
}

.drawer-button {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 5px;
  padding: 5px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 0.8125rem;
  cursor: pointer;
}

.drawer-button:hover:not(:disabled) {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.drawer-button:focus-visible,
.storage-project summary:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 2px;
}

.drawer-button:disabled {
  opacity: 0.55;
  cursor: wait;
}

.storage-track {
  display: flex;
  height: 7px;
  overflow: hidden;
  margin-top: 12px;
  border-radius: 999px;
  background: var(--bg-tertiary);
}

.project-share {
  background: var(--accent-color);
}
.shared-share {
  background: var(--success-color, #3b9980);
}
.resource-share {
  background: var(--text-secondary);
}

.storage-legend {
  display: grid;
  gap: 4px;
  margin-top: 10px;
  font-size: 0.8125rem;
}

.storage-legend div {
  display: flex;
  justify-content: space-between;
  gap: 10px;
}

.legend-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  margin-right: 6px;
  border-radius: 50%;
}

.storage-project summary {
  padding: 11px 14px;
  cursor: pointer;
}

.storage-project summary .storage-name {
  padding-left: 4px;
  font-weight: 650;
  overflow-wrap: anywhere;
}

.storage-project summary .font-mono-tech {
  float: right;
  margin-left: 8px;
}

.project-content {
  display: grid;
  gap: 10px;
  padding: 12px 14px;
  border-top: 1px solid var(--border-subtle);
}

.project-actions,
.workspace-badges {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.workspace-list {
  display: grid;
  gap: 7px;
}

.workspace-list li {
  padding: 8px 9px;
  border-radius: 8px;
  background: var(--bg-secondary);
}

.workspace-line {
  justify-content: start;
  font-size: 0.8125rem;
}

.workspace-line .storage-name {
  flex: 1;
  overflow-wrap: anywhere;
}

.folder-icon {
  padding: 3px 6px;
}
.workspace-track {
  height: 4px;
  margin-top: 7px;
}

.storage-badge {
  margin-top: 4px;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--text-primary);
  font-size: 0.6875rem;
}

.notice,
.muted {
  color: var(--text-secondary);
  font-size: 0.8125rem;
}

.notice {
  padding: 9px 11px;
  border-radius: 8px;
  background: var(--bg-secondary);
}

.safety-note {
  display: flex;
  gap: 8px;
  border-left: 2px solid var(--accent-color);
}
</style>
