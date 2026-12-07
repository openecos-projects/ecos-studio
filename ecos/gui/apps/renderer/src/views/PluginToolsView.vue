<template>
  <div class="resource-manager-view">
    <div class="manager-scrim" aria-hidden="true"></div>

    <section
      class="manager-dialog surface-popover"
      aria-labelledby="resource-manager-title"
    >
      <button
        type="button"
        class="manager-close"
        :aria-label="t('closeResourceManager')"
        @click="goHome"
      >
        <i class="ri-close-line" aria-hidden="true"></i>
      </button>

      <header class="manager-header">
        <h1 id="resource-manager-title">{{ t('resourceManager') }}</h1>
        <p>
          {{ t('resourceManagerDescription') }}
        </p>
        <button
          class="manager-storage-button"
          type="button"
          :disabled="storageOpening"
          @click="openStorage"
        >
          <i class="ri-hard-drive-3-line" aria-hidden="true"></i>
          {{ storageCopy.title }}
        </button>
      </header>

      <CliInstallerCard />
      <EccMcpConfigCard />

      <div class="manager-grid">
        <PluginManagerSidebar
          :items="sidebarItems"
          :active="categoryFilter"
          @select="categoryFilter = $event"
          @docs="openDocs"
        />

        <main class="manager-content-panel tech-card">
          <PluginManagerToolbar
            v-model:search="searchQuery"
            :tabs="tabItems"
            :active-tab="statusFilter"
            :result-count="filteredRows.length"
            :refreshing="pluginStore.refreshing"
            :mirror-preference="pluginStore.mirrorPreference"
            :mirror-busy="mirrorBusy"
            @mirror="changeMirrorPreference"
            @select-tab="statusFilter = $event"
            @refresh="pluginStore.refresh()"
          />

          <PluginFrontendReadiness
            v-if="categoryFilter === 'frontend'"
            :summary="frontendSummary"
          />

          <div
            v-if="managerErrorText"
            class="resource-error"
            :title="pluginStore.error ?? undefined"
          >
            {{ managerErrorText }}
          </div>

          <PluginQuickSetupSuites v-show="showSuites" :rows="resourceRows" />

          <PluginResourceCardGrid
            :rows="filteredRows"
            :loading="pluginStore.loading"
            :importing-ids="importingResourceIds"
            @action="handleCardAction"
            @install-version="
              (row, version) => pluginStore.installResource(row.resource.id, version)
            "
            @retry-with-cnb="
              (row, version) =>
                pluginStore.installResource(row.resource.id, version, 'cnb')
            "
            @homepage="handleHomepage"
            @clear-filters="clearFilters"
          />
        </main>
      </div>
    </section>
    <StorageDrawer
      v-if="!shell"
      :open="storageOpen"
      :project-roots="storageRoots"
      @close="storageOpen = false"
      @open-project="openStorageProject"
    />
  </div>
</template>

<script setup lang="ts">
import { useI18n } from '@/i18n'
import { computed, inject, onMounted, onUnmounted, ref } from 'vue'
import type { ResourceMirrorMode } from '@ecos-studio/shared'
import PluginQuickSetupSuites from '@/components/plugins/PluginQuickSetupSuites.vue'
import { useRouter } from 'vue-router'
import StorageDrawer from '@/components/storage/StorageDrawer.vue'
import { useStorageI18n } from '@/components/storage/storageI18n'
import { loadProjectHistory } from '@/utils/projectHistory'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import EccMcpConfigCard from '@/components/EccMcpConfigCard.vue'
import PluginFrontendReadiness from '@/components/plugins/PluginFrontendReadiness.vue'
import PluginManagerSidebar from '@/components/plugins/PluginManagerSidebar.vue'
import PluginManagerToolbar from '@/components/plugins/PluginManagerToolbar.vue'
import PluginResourceCardGrid from '@/components/plugins/PluginResourceCardGrid.vue'
import { usePluginStore } from '@/stores/pluginStore'
import { useConfirmDialog } from '@/composables/useConfirmDialog'
import { usePdkManager } from '@/composables/usePdkManager'
import { getDesktopApi } from '@/platform/desktop'
import {
  compactResourceMessage,
  resourceToRow,
  removalActionForRow,
  runPrimaryAction,
} from './pluginToolsRows'
import type { ResourceRow } from './pluginToolsRows'
import { homepageUrlFor } from './pluginResourceCards'
import type { PluginCardActionId } from './pluginResourceCards'
import {
  buildSidebarItems,
  buildStatusTabs,
  filterResourceRows,
  frontendReadiness,
} from './pluginManagerFilters'
import type { CategoryFilter, StatusFilter } from './pluginManagerFilters'

const { t } = useI18n()

const router = useRouter()
const shell = inject(SHELL_ACTIONS_KEY, null)
const storageCopy = useStorageI18n()
const storageOpen = ref(false)
const storageOpening = ref(false)
const storageRoots = ref<string[]>([])

async function openStorage() {
  if (shell) {
    shell.openStorage()
    return
  }
  storageOpening.value = true
  try {
    storageRoots.value = (await loadProjectHistory()).map(({ path }) => path)
  } catch {
    storageRoots.value = []
  } finally {
    storageOpen.value = true
    storageOpening.value = false
  }
}

function openStorageProject(projectRoot: string) {
  storageOpen.value = false
  void router.push({ name: 'Projects', query: { projectRoot } })
}
const pluginStore = usePluginStore()
const { requestConfirmation } = useConfirmDialog()
const { importPdk } = usePdkManager()

const searchQuery = ref('')
const mirrorBusy = ref(true)
const mirrorPreferenceErrorDetail = ref<string | null>(null)
const mirrorPreferenceErrorKey = ref<'mirrorReadError' | 'mirrorWriteError'>(
  'mirrorReadError',
)
const categoryFilter = ref<CategoryFilter>('all')
const statusFilter = ref<StatusFilter>('all')
const importingResourceIds = ref<Set<string>>(new Set())

const resourceRows = computed<ResourceRow[]>(() => {
  return pluginStore.resources.map((resource) => {
    const progress = pluginStore.resourceProgress[resource.id]
    const detail = pluginStore.resourceErrors[resource.id]
    if (
      detail &&
      (resource.status === 'available' || resource.status === 'update_available')
    ) {
      return resourceToRow({ ...resource, status: 'error', error: detail }, progress)
    }
    return resourceToRow(resource, progress)
  })
})

const managerErrorText = computed(() => {
  if (mirrorPreferenceErrorDetail.value !== null) {
    return t(mirrorPreferenceErrorKey.value, { error: mirrorPreferenceErrorDetail.value })
  }
  return pluginStore.error
    ? compactResourceMessage(pluginStore.error, t('resourceManagerError'))
    : null
})

const filteredRows = computed(() =>
  filterResourceRows(resourceRows.value, {
    category: categoryFilter.value,
    status: statusFilter.value,
    query: searchQuery.value,
  }),
)

const sidebarItems = computed(() => buildSidebarItems(resourceRows.value))
const tabItems = computed(() => buildStatusTabs(resourceRows.value))
const frontendSummary = computed(() => frontendReadiness(resourceRows.value))

const showSuites = computed(
  () =>
    ['all', 'tools', 'pdks'].includes(categoryFilter.value) &&
    statusFilter.value === 'all' &&
    !searchQuery.value.trim(),
)

onMounted(() => {
  void loadMirrorPreference()

  void pluginStore.fetchTools()
})

onUnmounted(() => {
  pluginStore.cleanup()
})

async function loadMirrorPreference() {
  try {
    await pluginStore.loadMirrorPreference()
  } catch (error) {
    mirrorPreferenceErrorKey.value = 'mirrorReadError'
    mirrorPreferenceErrorDetail.value = String(error)
  } finally {
    mirrorBusy.value = false
  }
}

async function changeMirrorPreference(mode: ResourceMirrorMode) {
  mirrorBusy.value = true
  mirrorPreferenceErrorDetail.value = null
  try {
    await pluginStore.setMirrorPreference(mode)
  } catch (error) {
    mirrorPreferenceErrorKey.value = 'mirrorWriteError'
    mirrorPreferenceErrorDetail.value = String(error)
  } finally {
    mirrorBusy.value = false
  }
}

function clearFilters(): void {
  searchQuery.value = ''
  categoryFilter.value = 'all'
  statusFilter.value = 'all'
}

async function handleCardAction(
  row: ResourceRow,
  action: PluginCardActionId,
): Promise<void> {
  switch (action) {
    case 'install':
    case 'update':
    case 'replace':
    case 'retry':
      await runPrimaryAction(row, pluginStore)
      return
    case 'cancel':
      await pluginStore.cancelResource(row.resource.id)
      return
    case 'validate':
      await pluginStore.validatePdk(row.resource.id)
      return
    case 'import_local':
      await handleLocalImport(row)
      return
    case 'uninstall':
    case 'remove_reference':
      await handleRowRemove(row)
      return
  }
}

async function handleLocalImport(row: ResourceRow): Promise<void> {
  if (importingResourceIds.value.has(row.id)) {
    return
  }

  const next = new Set(importingResourceIds.value)
  next.add(row.id)
  importingResourceIds.value = next
  try {
    if (row.type === 'pdk') {
      if (await importPdk()) {
        void pluginStore.fetchTools({ silent: true })
      }
      return
    }

    const desktopApi = getDesktopApi()
    const path = await desktopApi.dialog.pickDirectory({
      title: t('pluginToolsViewSelectLocalNameDirectory', { name: row.name }),
    })
    if (!path) {
      return
    }

    await pluginStore.importLocalResource(row.id, path)
  } finally {
    const done = new Set(importingResourceIds.value)
    done.delete(row.id)
    importingResourceIds.value = done
  }
}

async function handleRowRemove(row: ResourceRow): Promise<void> {
  const action = removalActionForRow(row)
  if (!action) return
  const isDestructive = action === 'uninstall'
  const confirmMsg = isDestructive
    ? t('pluginToolsViewAreYouSureYouWantToUninstall', { name: row.name })
    : t('pluginToolsViewRemoveReferenceToName', { name: row.name })
  if (
    !(await requestConfirmation({
      title: isDestructive
        ? t('pluginToolsViewUninstallResource')
        : t('pluginToolsViewRemoveResourceReference'),
      message: confirmMsg,
      confirmLabel: isDestructive ? t('uninstall') : t('pluginToolsViewRemoveReference'),
      cancelLabel: t('cancel'),
      tone: isDestructive ? 'danger' : 'warn',
    }))
  )
    return

  if (action === 'remove_reference') {
    if (row.type === 'pdk') {
      await pluginStore.removePdkReference(row.resource.id)
      return
    }
    await pluginStore.uninstallResource(row.resource.id)
    return
  }
  await pluginStore.uninstallResource(row.resource.id)
}

async function handleHomepage(row: ResourceRow): Promise<void> {
  const url = homepageUrlFor(row)
  if (!url) return
  try {
    await getDesktopApi().system.openExternal(url)
  } catch (error) {
    console.error('Failed to open homepage:', error)
  }
}

function goHome(): void {
  if (router.options.history.state.back) router.back()
  else void router.push('/')
}

async function openDocs(): Promise<void> {
  const docsUrl =
    'https://github.com/openecos-projects/ecos-studio/blob/main/ecos/docs/user-guide.md'
  try {
    await getDesktopApi().system.openExternal(docsUrl)
  } catch (error) {
    console.error('Failed to open documentation:', error)
  }
}
</script>

<style scoped>
/* ---- Layout ---- */
.resource-manager-view {
  --info-color: var(--accent-color);
  --info-bg: var(--accent-soft);
  --dialog-inline-gutter: clamp(24px, 6vw, 96px);
  --dialog-block-gutter: clamp(28px, 7vh, 64px);
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  overflow: hidden;
  isolation: isolate;
  color: var(--text-primary);
  background: var(--bg-secondary);
}

/* ---- Scrim ---- */
.manager-scrim {
  position: absolute;
  inset: 0;
  z-index: 1;
  background: color-mix(in srgb, var(--bg-primary) 70%, transparent);
}

/* ---- Dialog ---- */
.manager-dialog {
  position: relative;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: min(1280px, calc(100% - var(--dialog-inline-gutter)));
  height: min(760px, calc(100% - var(--dialog-block-gutter)));
  min-height: min(560px, calc(100% - var(--dialog-block-gutter)));
  margin: 0 auto;
  padding: clamp(24px, 3.2vh, 36px) clamp(24px, 3vw, 38px) clamp(24px, 3.4vh, 38px);
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: 16px;
}

.manager-close {
  position: absolute;
  top: 38px;
  right: 38px;
  display: grid;
  width: 28px;
  height: 28px;
  place-items: center;
  border: 0;
  border-radius: 8px;
  color: var(--text-secondary);
  background: transparent;
  cursor: pointer;
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.manager-close:hover {
  color: var(--text-primary);
  background: color-mix(in srgb, var(--text-primary) 6%, transparent);
}

/* ---- Header ---- */
.manager-header {
  flex: 0 0 auto;
  padding-right: 42px;
  margin-bottom: clamp(18px, 3vh, 28px);
}

.manager-header h1 {
  margin: 0;
  color: var(--text-primary);
  font-size: 22px;
  font-weight: 750;
  letter-spacing: 0;
}

.manager-header p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

/* ---- Grid ---- */
.manager-grid {
  display: grid;
  grid-template-columns: minmax(170px, 200px) minmax(0, 1fr);
  gap: 12px;
  min-height: 0;
  margin-top: 14px;
  overflow: hidden;
  flex: 1 1 auto;
}

.manager-content-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  padding: 16px;
  overflow: hidden;
  border: 1px solid var(--border-color);
  border-radius: 12px;
}

.resource-error {
  margin-bottom: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--danger-color);
  background: var(--danger-bg);
  font-size: 12px;
}

.manager-storage-button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  margin-top: 10px;
  padding: 5px 9px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
  cursor: pointer;
}

.manager-storage-button:hover:not(:disabled),
.manager-close:hover {
  color: var(--accent-color);
  background: var(--accent-soft);
}

.manager-storage-button:disabled {
  cursor: wait;
}

/* ---- Responsive ---- */
@media (max-width: 1240px) {
  .manager-dialog {
    --dialog-inline-gutter: 40px;
    --dialog-block-gutter: 40px;
    width: min(980px, calc(100% - var(--dialog-inline-gutter)));
    height: calc(100% - var(--dialog-block-gutter));
    min-height: 0;
  }

  .manager-grid {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    padding-right: 2px;
  }

  .manager-content-panel {
    flex: 0 0 clamp(280px, 42vh, 420px);
    min-height: 280px;
  }
}

@media (max-width: 767px) {
  .resource-manager-view {
    --dialog-inline-gutter: 24px;
    --dialog-block-gutter: 24px;
  }

  .manager-dialog {
    width: calc(100% - 24px);
    height: calc(100% - var(--dialog-block-gutter));
    padding: 24px 18px;
  }

  .manager-close {
    top: 24px;
    right: 18px;
  }
}
</style>
