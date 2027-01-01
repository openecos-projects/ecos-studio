<template>
  <div class="resource-manager-view">
    <section class="manager-dialog" aria-labelledby="resource-manager-title">
      <header class="manager-header">
        <div class="manager-header-copy">
          <h1 id="resource-manager-title">{{ t('resourceManager') }}</h1>
          <p>
            {{ t('resourceManagerDescription') }}
          </p>
        </div>
        <div class="manager-header-actions">
          <label class="mirror-source">
            {{ t('downloadSource') }}
            <select
              :value="pluginStore.mirrorPreference"
              :disabled="mirrorBusy"
              @change="changeMirror"
            >
              <option value="auto">{{ t('mirrorAuto') }}</option>
              <option value="cnb">{{ t('mirrorCnb') }}</option>
              <option value="github">GitHub</option>
            </select>
          </label>

          <button
            class="manager-storage-button"
            type="button"
            :disabled="storageOpening"
            @click="openStorage"
          >
            <i class="ri-hard-drive-3-line" aria-hidden="true"></i>
            {{ storageCopy.title }}
          </button>
          <button
            type="button"
            class="manager-close"
            :aria-label="t('closeResourceManager')"
            @click="goHome"
          >
            <i class="ri-close-line" aria-hidden="true"></i>
          </button>
        </div>
      </header>

      <div class="manager-body">
        <div class="manager-top-cards">
          <PdkTierPanel
            ref="pdkPanel"
            :importing-pdk="importingResourceIds.has('pdk:ics55')"
            @import-pdk="handleLocalImport()"
            @refresh="handleEnvironmentRefresh"
          >
            <CliInstallerCard ref="cliCard" @refresh="handleEnvironmentRefresh" />
          </PdkTierPanel>
          <EccMcpConfigCard shared-panel ref="mcpCard" @resources="openSuites" />
        </div>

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
              @select-tab="statusFilter = $event"
              @refresh="handleToolbarRefresh"
            />

            <p
              v-if="ecosup.mode === 'external' || ecosup.state.hostPdkConfigured"
              role="status"
              class="px-3 py-2 text-xs text-(--text-secondary)"
            >
              <strong v-if="ecosup.mode === 'external'"
                >{{ ui('External ECC selected') }} ·
              </strong>
              <strong v-if="ecosup.state.hostPdkConfigured"
                >{{ ui('Host PDK configured') }} ·
              </strong>
              {{
                ui(
                  'Host tools and PDKs are excluded from managed installs. Check Environment Doctor for readiness.',
                )
              }}
            </p>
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

            <PluginQuickSetupSuites
              ref="suites"
              @review="reviewPlan"
              v-show="showSuites"
              :rows="resourceRows"
            />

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
import { ui } from '@/i18n/messages'
import { useI18n } from '@/i18n'
import { computed, inject, nextTick, onMounted, ref, watch } from 'vue'
import { useEcosupStore } from '@/stores/ecosupStore'
import type { EcosupSuite, ResourceMirrorMode } from '@ecos-studio/shared'
import PluginQuickSetupSuites from '@/components/plugins/PluginQuickSetupSuites.vue'
import { useRouter } from 'vue-router'
import StorageDrawer from '@/components/storage/StorageDrawer.vue'
import { useStorageI18n } from '@/components/storage/storageI18n'
import { loadProjectHistory } from '@/utils/projectHistory'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import CliInstallerCard from '@/components/CliInstallerCard.vue'
import EccMcpConfigCard from '@/components/EccMcpConfigCard.vue'
import PdkTierPanel from '@/components/PdkTierPanel.vue'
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
  void router.push({ name: 'Projects', query: { projectRoot } })?.catch(reportActionError)
}
const pluginStore = usePluginStore()
const ecosup = useEcosupStore()
function reviewPlan(suite: EcosupSuite) {
  pdkPanel.value?.focus()
  void ecosup.requestSuitePreview(suite)?.catch(reportActionError)
}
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
const pdkPanel = ref<InstanceType<typeof PdkTierPanel>>()
const cliCard = ref<InstanceType<typeof CliInstallerCard>>()
const mcpCard = ref<InstanceType<typeof EccMcpConfigCard>>()

const resourceStateFingerprint = computed(() =>
  pluginStore.resources
    .map(
      (resource) =>
        `${resource.id}:${resource.status}:${resource.installed_version ?? ''}:${resource.path ?? ''}`,
    )
    .join('|'),
)

watch(resourceStateFingerprint, (next, previous) => {
  if (previous !== undefined && next !== previous) {
    void mcpCard.value?.refreshStatus()?.catch(reportActionError)
  }
})

async function handleEnvironmentRefresh(): Promise<void> {
  await Promise.all([
    pluginStore.fetchTools({ silent: true }),
    mcpCard.value?.refreshStatus(),
  ]).catch(reportActionError)
}

async function refreshToolchain() {
  await ecosup.refresh()
  if (ecosup.mode === 'ecosup') await ecosup.checkUpdates()
}

async function handleToolbarRefresh(): Promise<void> {
  await Promise.all([
    pluginStore.refresh(),
    refreshToolchain(),
    cliCard.value?.refreshStatus(),
    mcpCard.value?.refreshStatus(),
  ]).catch(reportActionError)
}

const resourceRows = computed<ResourceRow[]>(() => {
  const resources = ecosup.unsupportedPlatform
    ? pluginStore.resources.filter(
        (resource) =>
          resource.type !== 'pdk' &&
          resource.provider !== 'ecosup' &&
          !resource.platform?.startsWith('linux') &&
          resource.id !== 'tool:ecc',
      )
    : pluginStore.resources
  return resources.map((resource) => {
    if (resource.provider === 'ecosup') {
      const component =
        resource.pdk_origin === 'ecosup-archived'
          ? undefined
          : ecosup.componentProgressFor(resource.id)
      return resourceToRow(resource, undefined, component, ecosup.busy)
    }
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
    !ecosup.unsupportedPlatform &&
    ['all', 'tools', 'pdks'].includes(categoryFilter.value) &&
    statusFilter.value === 'all' &&
    !searchQuery.value.trim(),
)

onMounted(() => {
  void loadMirrorPreference()

  void pluginStore.fetchTools()
})

function reportActionError(error: unknown) {
  pluginStore.error = error instanceof Error ? error.message : String(error)
}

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

function changeMirror(event: Event): void {
  const select = event.target as HTMLSelectElement
  const mode = select.value
  select.value = pluginStore.mirrorPreference
  if (mode === 'auto' || mode === 'cnb' || mode === 'github')
    void changeMirrorPreference(mode)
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

const suites = ref<InstanceType<typeof PluginQuickSetupSuites>>()
async function openSuites() {
  clearFilters()
  await nextTick()
  const details = suites.value?.$el
  if (details instanceof HTMLDetailsElement) {
    details.open = true
    details.scrollIntoView({ block: 'nearest' })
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
  try {
    switch (action) {
      case 'review_plan':
        if (row.resource.ecosup_suite) reviewPlan(row.resource.ecosup_suite)
        return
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
  } catch (error) {
    reportActionError(error)
  }
}

async function handleLocalImport(row?: ResourceRow): Promise<void> {
  const id = row?.id ?? 'pdk:ics55'
  if (importingResourceIds.value.has(id)) {
    return
  }

  const next = new Set(importingResourceIds.value)
  next.add(id)
  importingResourceIds.value = next
  try {
    if (!row || row.type === 'pdk') {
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

    await pluginStore.importLocalResource(id, path)
  } catch (error) {
    reportActionError(error)
  } finally {
    const done = new Set(importingResourceIds.value)
    done.delete(id)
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
  else void router.push('/')?.catch(reportActionError)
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
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  isolation: isolate;
  color: var(--text-primary);
  background: var(--bg-primary);
}

/* ---- Full-window page shell ---- */
.manager-dialog {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: transparent;
}

/* ---- Header ---- */
.manager-header {
  display: flex;
  flex: 0 0 auto;
  align-items: center;
  justify-content: space-between;
  gap: 16px;
  padding: 14px 20px;
  border-bottom: 1px solid var(--border-subtle);
  background: var(--bg-primary);
}

.manager-header-copy {
  min-width: 0;
  flex: 1 1 auto;
}

.manager-header h1 {
  margin: 0;
  color: var(--text-primary);
  font-size: 20px;
  font-weight: 750;
  line-height: 1.2;
  letter-spacing: 0;
}

.manager-header p {
  margin: 4px 0 0;
  color: var(--text-secondary);
  font-size: 13px;
}

.manager-header-actions {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 8px;
}

.mirror-source {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.mirror-source select {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 3px 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
}

.manager-close {
  display: grid;
  width: 30px;
  height: 30px;
  place-items: center;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  color: var(--text-secondary);
  background: var(--bg-secondary);
  cursor: pointer;
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.manager-storage-button {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  min-height: 30px;
  padding: 5px 10px;
  border: 1px solid var(--border-subtle);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
  white-space: nowrap;
}

.manager-storage-button:hover:not(:disabled),
.manager-close:hover {
  color: var(--accent-color);
  background: var(--accent-soft);
}

.manager-storage-button:disabled {
  cursor: wait;
}

/* ---- Scrollable body ---- */
.manager-body {
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  min-height: 0;
  overflow-x: hidden;
  overflow-y: auto;
  padding: 16px 20px 24px;
}

.manager-top-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(440px, 100%), 1fr));
  gap: 12px;
  align-items: stretch;
  flex: 0 0 auto;
}

/* ---- Main Grid ---- */
.manager-grid {
  display: grid;
  grid-template-columns: 220px minmax(0, 1fr);
  gap: 16px;
  align-items: start;
  min-width: 0;
  flex: 1 0 auto;
}

.manager-content-panel {
  display: flex;
  flex-direction: column;
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid var(--border-color);
  border-radius: 12px;
  background: var(--bg-secondary);
}

.resource-error {
  margin-bottom: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--danger-color);
  background: var(--danger-bg);
  font-size: 12px;
}

/* ---- Responsive ---- */
@media (max-width: 960px) {
  .manager-grid {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 767px) {
  .manager-header {
    flex-wrap: wrap;
    padding: 12px 14px;
  }

  .manager-body {
    padding: 12px 14px 20px;
  }

  .manager-content-panel {
    padding: 12px;
  }
}
</style>
