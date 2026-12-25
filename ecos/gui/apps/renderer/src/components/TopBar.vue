<template>
  <div class="topbar shell-chrome">
    <!-- 左侧：应用图标和菜单栏 -->
    <div class="topbar-left" @mousedown.stop>
      <!-- 应用图标 -->
      <div class="app-icon">
        <i class="ri-cpu-line"></i>
      </div>

      <!-- 菜单项（带下拉菜单） -->
      <div class="menu-items" ref="menuBarRef">
        <div v-for="menu in menus" :key="menu.label" class="menu-wrapper">
          <button
            @click="toggleMenu(menu.action)"
            @mouseenter="handleMenuHover(menu.action)"
            class="menu-btn"
            :class="{ 'menu-btn-active': activeMenu === menu.action }"
          >
            {{ menu.label }}
          </button>
          <!-- 下拉菜单 -->
          <div
            v-if="activeMenu === menu.action && menu.children"
            class="dropdown-menu surface-popover"
          >
            <template v-for="(item, idx) in menu.children" :key="idx">
              <div v-if="item.separator" class="dropdown-separator" />
              <button
                v-else
                @click="handleItemClick(item.event)"
                class="dropdown-item"
                :disabled="item.disabled"
                :title="item.title"
              >
                <i v-if="item.icon" :class="item.icon" class="item-icon" />
                <span class="item-label">{{ item.label }}</span>
                <span v-if="item.shortcut" class="item-shortcut">{{
                  item.shortcut
                }}</span>
              </button>
            </template>
          </div>
        </div>
      </div>
    </div>

    <div class="topbar-center" data-window-drag-region>
      <span v-if="isWorkspaceRoute && titleLabel" class="project-name">{{
        titleLabel
      }}</span>
      <button
        v-else-if="titleLabel"
        type="button"
        class="project-name-return"
        :title="`${t('shellActiveWorkspace')}: ${titleLabel}`"
        :aria-label="`${t('shellActiveWorkspace')}: ${titleLabel}`"
        @mousedown.stop
        @click="emit('open-workspace')"
      >
        <i class="ri-cpu-line" aria-hidden="true" />
        <span class="project-name-return-label">{{ titleLabel }}</span>
      </button>
    </div>

    <!-- 右侧：窗口控制按钮 -->
    <div class="topbar-right" @mousedown.stop>
      <button
        type="button"
        class="window-btn command-trigger-btn"
        :title="`${t('shellCommandPalette')} (${paletteShortcut})`"
        :aria-label="t('shellCommandPalette')"
        aria-haspopup="dialog"
        @click="openCommandPalette"
      >
        <i class="ri-search-line text-base" aria-hidden="true" />
      </button>
      <button
        v-if="desktopApi.copilot"
        type="button"
        class="window-btn"
        :class="{ active: copilot.open }"
        title="EDA Copilot"
        aria-label="EDA Copilot"
        aria-controls="ai-copilot-drawer"
        :aria-pressed="copilot.open"
        @click="copilot.open = !copilot.open"
      >
        <i class="ri-sparkling-2-line text-base" aria-hidden="true"></i>
      </button>
      <BackgroundTasksButton ref="backgroundTasks" />
      <ShutdownStatusButton />
      <NotificationCenter />
      <ThemePaletteButton />
      <button
        type="button"
        class="window-btn topbar-locale-btn"
        :title="t('switchLanguage')"
        :aria-label="t('switchLanguage')"
        @click="toggleLocale"
      >
        <i class="ri-global-line" aria-hidden="true" />
        <span class="topbar-locale-code" translate="no">{{
          locale === 'en' ? 'ZH' : 'EN'
        }}</span>
      </button>
      <template v-if="desktopApi">
        <!-- 最小化 -->
        <button
          @click="handleMinimize"
          class="window-btn"
          :aria-label="t('topBarMinimizeWindow')"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="2" y="5.5" width="8" height="1" fill="currentColor" />
          </svg>
        </button>
        <!-- 最大化 / 还原 -->
        <button
          @click="handleMaximize"
          class="window-btn"
          :aria-label="isMaximized ? t('restoreWindow') : t('maximizeWindow')"
        >
          <!-- 最大化：单框 -->
          <svg
            v-if="!isMaximized"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <rect
              x="2.5"
              y="2.5"
              width="9"
              height="9"
              fill="none"
              stroke="currentColor"
              stroke-width="1"
            />
          </svg>
          <!-- 还原：重叠双框 -->
          <svg v-else width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <rect
              x="4.5"
              y="4.5"
              width="7.5"
              height="7.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1"
            />
            <rect
              x="2.5"
              y="2.5"
              width="7.5"
              height="7.5"
              fill="none"
              stroke="currentColor"
              stroke-width="1"
            />
          </svg>
        </button>
        <!-- 关闭 -->
        <button
          @click="handleClose"
          class="window-btn window-btn-close"
          :aria-label="t('topBarCloseWindow')"
        >
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M3 3L9 9M9 3L3 9"
              stroke="currentColor"
              stroke-width="1.2"
              stroke-linecap="round"
            />
          </svg>
        </button>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { AppMenuAction } from '@ecos-studio/shared'
import { appMenuActionIds } from '@ecos-studio/shared'
import { ref, onMounted, onUnmounted, computed, toRef, watch } from 'vue'
import { useCopilotStore } from '@/stores/copilotStore'
import { useI18n } from '@/i18n'
import ThemePaletteButton from './ThemePaletteButton.vue'
import { commandPaletteShortcut } from '@/shell/shellActions'
import { useRoute } from 'vue-router'
import { getDesktopApi } from '@/platform/desktop'
import NotificationCenter from '@/components/NotificationCenter.vue'
import BackgroundTasksButton from '@/components/BackgroundTasksButton.vue'
import ShutdownStatusButton from '@/components/ShutdownStatusButton.vue'
import {
  formatRetainedWorkspaceLabel,
  isActiveWorkspaceRoute,
} from '@/utils/workspaceNavigation'
import { useWorkspaceTitle } from '@/composables/useWorkspaceTitle'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
// ---- 类型定义 ----
interface DropdownItem {
  label?: string
  icon?: string
  shortcut?: string
  event?: AppMenuAction
  separator?: boolean
  disabled?: boolean
  title?: string
}

interface Menu {
  label: string
  action: string
  children?: DropdownItem[]
}

const route = useRoute()
const isWorkspaceRoute = computed(() => isActiveWorkspaceRoute(route.path))
// ---- Props & Emits ----
const props = defineProps<{
  projectName?: string | null
  workspacePath?: string | null
  backendWorkspace?: boolean
  hasWorkspace?: boolean
  mutationsDisabled?: boolean
  signoffExportDisabled?: boolean
  workspaceUpdateDisabled?: boolean
}>()

const emit = defineEmits<{
  (e: 'menu-action', action: AppMenuAction): void
  (e: 'open-command-palette'): void
  (e: 'open-workspace'): void
}>()

const hasRetainedWorkspace = computed(() =>
  Boolean(props.workspacePath?.trim() || props.projectName?.trim()),
)

const retainedManifestOwner = ref('')
let manifestResolutionToken = 0

function normalizeSlashPath(path: string): string {
  const normalized = path.trim().replace(/\\/g, '/')
  if (normalized.endsWith('/') && normalized.length > 1) return normalized.slice(0, -1)
  return normalized
}

watch(
  () => normalizeSlashPath(props.workspacePath ?? ''),
  (workspacePath) => {
    const token = ++manifestResolutionToken
    retainedManifestOwner.value = ''
    if (!workspacePath) return
    void discoverProjectForWorkspace(workspacePath)
      .then((manifest) => {
        if (token !== manifestResolutionToken) return
        const listed = manifest?.workspaces.some(
          (workspace) => normalizeSlashPath(workspace.workspace_path) === workspacePath,
        )
        retainedManifestOwner.value = listed ? (manifest?.name || '').trim() : ''
      })
      .catch(() => {
        if (token === manifestResolutionToken) retainedManifestOwner.value = ''
      })
  },
  { immediate: true },
)

const workspaceTitle = useWorkspaceTitle({
  workspacePath: toRef(props, 'workspacePath'),
  fallbackName: toRef(props, 'projectName'),
})
const titleLabel = computed(() => {
  if (isWorkspaceRoute.value) return workspaceTitle.value
  if (!hasRetainedWorkspace.value) return ''
  return formatRetainedWorkspaceLabel({
    workspacePath: props.workspacePath,
    fallbackName: props.projectName,
    owner: retainedManifestOwner.value,
  })
})

const { locale, t, toggleLocale } = useI18n()
const copilot = useCopilotStore()
const paletteShortcut = commandPaletteShortcut(navigator.platform)
const backgroundTasks = ref<InstanceType<typeof BackgroundTasksButton> | null>(null)
defineExpose({ openBackgroundTasks: () => backgroundTasks.value?.openTasks() })
const isMac = /Mac/i.test(navigator.platform)
const shortcutModifier = isMac ? '⌘' : 'Ctrl+'
const shiftedShortcutModifier = isMac ? '⇧⌘' : 'Ctrl+Shift+'
const desktopApi = getDesktopApi()

function openCommandPalette(): void {
  activeMenu.value = null
  emit('open-command-palette')
}

// ---- 菜单配置 ----
const menus = computed<Menu[]>(() => [
  {
    label: t('genericFile'),
    action: 'file',
    children: [
      {
        label: t('topBarNewWindow'),
        icon: 'ri-window-line',
        shortcut: `${shiftedShortcutModifier}N`,
        event: appMenuActionIds.newWindow,
      },
      {
        label: t('newWorkspace'),
        icon: 'ri-add-line',
        shortcut: `${shortcutModifier}N`,
        event: appMenuActionIds.newProject,
        disabled: props.mutationsDisabled,
      },
      {
        label: t('topBarOpenWorkspace'),
        icon: 'ri-folder-open-line',
        shortcut: `${shortcutModifier}O`,
        event: appMenuActionIds.openProject,
      },
      {
        label: t('updateWorkspace'),
        icon: 'ri-settings-3-line',
        event: appMenuActionIds.reconfigureWorkspace,
        disabled:
          !isWorkspaceRoute.value ||
          !props.hasWorkspace ||
          props.mutationsDisabled ||
          props.workspaceUpdateDisabled,
        title: props.workspaceUpdateDisabled
          ? t('topBarWorkspaceUpdateIsUnavailableWhileItsFlow')
          : undefined,
      },
      ...(props.backendWorkspace
        ? [
            {
              label: t('topBarExportSignoffPackage'),
              icon: 'ri-archive-line',
              event: appMenuActionIds.exportSignoffPackage,
              disabled: !props.hasWorkspace || props.signoffExportDisabled,
              title: props.signoffExportDisabled
                ? t('topBarSignoffExportIsUnavailableWhileAFlow')
                : undefined,
            },
            {
              label: t('topBarExportDesignSummary'),
              icon: 'ri-file-chart-line',
              event: appMenuActionIds.exportDesignSummary,
              disabled: !props.hasWorkspace,
            },
          ]
        : []),
    ],
  },
  {
    label: t('topBarView'),
    action: 'view',
    children: [
      ...(props.backendWorkspace
        ? [
            {
              label: t('topBarDEFLayout'),
              icon: 'ri-layout-line',
              event: appMenuActionIds.viewDef,
            },
            {
              label: t('topBarGDSLayout'),
              icon: 'ri-stack-line',
              event: appMenuActionIds.viewGds,
            },
            { separator: true },
          ]
        : []),
      {
        label: t('topBarZoomIn'),
        icon: 'ri-zoom-in-line',
        shortcut: `${shortcutModifier}+`,
        event: appMenuActionIds.zoomIn,
      },
      {
        label: t('topBarZoomOut'),
        icon: 'ri-zoom-out-line',
        shortcut: `${shortcutModifier}−`,
        event: appMenuActionIds.zoomOut,
      },
      {
        label: t('topBarResetZoom'),
        icon: 'ri-refresh-line',
        shortcut: `${shortcutModifier}0`,
        event: appMenuActionIds.zoomReset,
      },
    ],
  },
  {
    label: t('topBarHelp'),
    action: 'help',
    children: [
      {
        label: t('topBarUserGuide'),
        icon: 'ri-book-open-line',
        event: appMenuActionIds.documentation,
      },
      { separator: true },
      {
        label: t('topBarAbout'),
        icon: 'ri-information-line',
        event: appMenuActionIds.about,
      },
    ],
  },
])

// ---- 下拉菜单状态 ----
const activeMenu = ref<string | null>(null)
const menuBarRef = ref<HTMLElement | null>(null)
const topbarOverlayEvent = 'ecos-topbar-overlay-open'

/** 切换菜单展开/收起 */
const toggleMenu = (action: string) => {
  activeMenu.value = activeMenu.value === action ? null : action
}

/** 鼠标悬浮切换（仅当已有菜单打开时） */
const handleMenuHover = (action: string) => {
  if (activeMenu.value && activeMenu.value !== action) {
    activeMenu.value = action
  }
}

/** 下拉项点击 */
const handleItemClick = (event?: AppMenuAction) => {
  activeMenu.value = null
  if (event) emit('menu-action', event)
}

function closeForOverlay(event: Event): void {
  if ((event as CustomEvent<string>).detail === 'theme-palette') activeMenu.value = null
}

/** 点击菜单栏外部关闭 */
const handleClickOutside = (e: MouseEvent) => {
  if (menuBarRef.value && !menuBarRef.value.contains(e.target as Node)) {
    activeMenu.value = null
  }
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  const tag = target.tagName
  return (
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable
  )
}

/** Close menus on Escape and handle File menu shortcuts. */
const handleKeydown = (e: KeyboardEvent) => {
  if (e.key === 'Escape') {
    activeMenu.value = null
    return
  }

  if (e.repeat || isEditableKeyboardTarget(e.target)) return

  const mod = e.metaKey || e.ctrlKey
  if (!mod) return

  const key = e.key.toLowerCase()
  if (e.shiftKey && key === 'n') {
    e.preventDefault()
    activeMenu.value = null
    emit('menu-action', appMenuActionIds.newWindow)
    return
  }
  if (!e.shiftKey && key === 'n') {
    e.preventDefault()
    activeMenu.value = null
    if (!props.mutationsDisabled) emit('menu-action', appMenuActionIds.newProject)
    return
  }
  if (!e.shiftKey && key === 'o') {
    e.preventDefault()
    activeMenu.value = null
    emit('menu-action', appMenuActionIds.openProject)
  }
}

const isMaximized = ref(false)
let unlistenMaximizedChanged: (() => void) | undefined

async function syncMaximizedState() {
  try {
    isMaximized.value = await desktopApi.window.isMaximized()
  } catch {
    /* ignore */
  }
}

onMounted(async () => {
  document.addEventListener('click', handleClickOutside)
  document.addEventListener('keydown', handleKeydown)
  document.addEventListener(topbarOverlayEvent, closeForOverlay)

  void syncMaximizedState()
  unlistenMaximizedChanged = desktopApi.window.onMaximizedChanged((nextIsMaximized) => {
    isMaximized.value = nextIsMaximized
  })
})

onUnmounted(() => {
  document.removeEventListener('click', handleClickOutside)
  document.removeEventListener('keydown', handleKeydown)
  document.removeEventListener(topbarOverlayEvent, closeForOverlay)
  unlistenMaximizedChanged?.()
})

// ---- 窗口控制 ----
const handleMinimize = async () => {
  await desktopApi.window.minimize()
}

const handleMaximize = async () => {
  await desktopApi.window.toggleMaximize()
}

const handleClose = async () => {
  await desktopApi.window.close()
}
</script>

<style scoped>
.topbar {
  height: 40px;
  width: 100%;
  -webkit-app-region: no-drag;
  display: flex;
  align-items: center;
  user-select: none;
  -webkit-user-select: none;
  border-bottom: 1px solid var(--border-color);
  position: relative;
  z-index: 100;
  cursor: default;
}

/* 左侧区域 */
.topbar-left {
  display: flex;
  align-items: center;
  height: 100%;
  padding-left: 16px;
  gap: 8px;
  z-index: 30;
  position: relative;
  -webkit-app-region: no-drag;
}

.app-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  color: var(--accent-color);
  font-size: 18px;
}

.app-icon-img {
  width: 20px;
  height: 20px;
  object-fit: contain;
  display: block;
  -webkit-user-drag: none;
  user-select: none;
  pointer-events: none;
}

.menu-items {
  display: flex;
  align-items: center;
  height: 100%;
  gap: 2px;
}

/* 菜单项容器（含下拉） */
.menu-wrapper {
  position: relative;
  height: 100%;
  display: flex;
  align-items: center;
}

.menu-btn {
  height: 100%;
  padding: 0 10px;
  font-size: 13px;
  color: var(--text-secondary);
  background: transparent;
  border: none;
  cursor: pointer;
  display: flex;
  align-items: center;
  justify-content: center;
  transition: background-color 100ms ease;
  border-radius: 4px;
}

.menu-btn:hover,
.menu-btn-active {
  color: var(--text-primary);
  background: var(--bg-secondary);
}

/* ===== 下拉菜单 ===== */
.dropdown-menu {
  position: absolute;
  top: 100%;
  left: 0;
  min-width: 220px;
  padding: 4px;
  border-radius: 8px;
  z-index: 1000;
}

.dropdown-separator {
  height: 1px;
  margin: 4px 8px;
  background: var(--border-color);
}

.dropdown-item {
  display: flex;
  align-items: center;
  width: 100%;
  padding: 6px 12px;
  font-size: 13px;
  color: var(--text-primary);
  background: transparent;
  border: none;
  border-radius: 5px;
  cursor: pointer;
  gap: 10px;
  transition: background-color 0.12s;
  text-align: left;
}

.dropdown-item:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}

.dropdown-item:hover .item-icon {
  color: var(--accent-color);
}

.dropdown-item:hover .item-shortcut {
  color: var(--text-secondary);
}

.dropdown-item:disabled {
  opacity: 0.4;
  cursor: not-allowed;
}

.dropdown-item:disabled:hover {
  background: transparent;
  color: var(--text-primary);
}

.item-icon {
  font-size: 15px;
  color: var(--text-secondary);
  width: 18px;
  text-align: center;
  flex-shrink: 0;
}

.item-label {
  flex: 1;
}

.item-shortcut {
  font-size: 12px;
  color: var(--text-secondary);
  opacity: 0.6;
  flex-shrink: 0;
}

.topbar-center {
  display: flex;
  flex: 1;
  align-items: center;
  justify-content: center;
  min-width: 0;
  height: 100%;
  pointer-events: none;
}

.project-name {
  max-width: 30vw;
  font-size: 12px;
  font-weight: 500;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.project-name-return {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  max-width: min(34vw, 360px);
  height: 24px;
  padding: 0 10px;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
  pointer-events: auto;
  -webkit-app-region: no-drag;
  transition:
    background-color 120ms ease,
    border-color 120ms ease,
    color 120ms ease;
}

.project-name-return i {
  flex-shrink: 0;
  font-size: 13px;
  color: var(--accent-color);
}

.project-name-return-label {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.project-name-return:hover {
  border-color: var(--accent-color);
  background: var(--accent-soft);
  color: var(--text-primary);
}

.project-name-return:focus:not(:focus-visible) {
  outline: none;
}

.project-name-return:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: 1px;
}

/* 右侧窗口控制 */
.topbar-right {
  display: flex;
  align-items: center;
  height: 100%;
  z-index: 1;
  position: relative;
  -webkit-app-region: no-drag;
}

.window-btn {
  width: 46px;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  background: transparent;
  border: none;
  cursor: pointer;
  color: var(--text-secondary);
  transition: background-color 100ms ease;
}

.topbar :is(.window-btn, .menu-btn):focus:not(:focus-visible) {
  outline: none;
}

.topbar :is(.window-btn, .menu-btn):focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}

.window-btn:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
}

.window-btn.active {
  background: var(--bg-secondary);
  color: var(--accent-color);
}

.topbar-locale-btn {
  width: auto;
  min-width: 46px;
  padding: 0 8px;
  gap: 4px;
  font-size: 15px;
}

.topbar-locale-code {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  line-height: 1;
}

.window-btn-close {
  border-radius: 0;
}

.window-btn-close:hover {
  background: #e81163;
  color: white;
}

body.window-maximized .topbar {
  border-radius: 0;
}

body.window-maximized .window-btn-close {
  border-radius: 0;
}
</style>
