<template>
  <footer
    class="frontend-run-footer border-t border-(--border-color) bg-(--bg-secondary)/30 p-3"
    :class="{ 'frontend-run-footer--compact': compact }"
  >
    <div class="frontend-run-control">
      <span
        v-if="!compact"
        class="frontend-run-status"
        :aria-label="ui('Frontend flow result')"
      >
        <span class="status-dot" :class="flowResult === 'success' && 'is-success'" />
        <span class="status-dot" :class="flowResult === 'failed' && 'is-failed'" />
      </span>

      <div class="frontend-run-mode" @click.stop>
        <button
          type="button"
          class="frontend-run-mode__trigger"
          :disabled="busy"
          :aria-label="t('frontendRunMode')"
          :aria-expanded="showModeMenu"
          @click="showModeMenu = !showModeMenu"
        >
          <i :class="runModes[activeRunMode].icon" aria-hidden="true" />
          <span v-if="!compact">{{ runModes[activeRunMode].label }}</span>
          <i
            class="ri-arrow-down-s-line ml-auto transition-transform"
            :class="showModeMenu && 'rotate-180'"
            aria-hidden="true"
          />
        </button>

        <Transition name="mode-menu">
          <div v-if="showModeMenu" class="frontend-run-mode__menu">
            <button
              v-for="(mode, key) in runModes"
              :key="key"
              type="button"
              class="frontend-run-mode__item"
              :class="activeRunMode === key && 'is-active'"
              @click="handleRunModeSelect(key)"
            >
              <i :class="mode.icon" aria-hidden="true" />
              <span>{{ mode.label }}</span>
            </button>
          </div>
        </Transition>
      </div>

      <button
        type="button"
        class="frontend-run-button"
        :class="busy && 'is-running'"
        :disabled="busy"
        :title="runModes[activeRunMode].label"
        :aria-label="runModes[activeRunMode].label"
        @click="run"
      >
        <i
          :class="busy ? 'ri-loader-4-line animate-spin' : runModes[activeRunMode].icon"
          aria-hidden="true"
        />
      </button>
    </div>
  </footer>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, onMounted, onUnmounted, ref } from 'vue'
import type { FlowRunModeKey } from '@/composables/useFlowRunMode'
import { useI18n } from '@/i18n'

defineProps<{ busy: boolean; compact?: boolean; flowResult: string }>()
const emit = defineEmits<{ run: [rerun: boolean] }>()
const { t } = useI18n()
const showModeMenu = ref(false)
const activeRunMode = defineModel<FlowRunModeKey>({ required: true })
const runModes = computed(() => ({
  run: { icon: 'ri-play-fill', label: t('frontendRunFlow') },
  rerun: { icon: 'ri-restart-line', label: t('frontendRerunFlow') },
}))

function closeModeMenu(): void {
  showModeMenu.value = false
}

function handleRunModeSelect(mode: FlowRunModeKey): void {
  activeRunMode.value = mode
  closeModeMenu()
}

function run(): void {
  closeModeMenu()
  emit('run', activeRunMode.value === 'rerun')
}

onMounted(() => document.addEventListener('click', closeModeMenu))
onUnmounted(() => document.removeEventListener('click', closeModeMenu))
</script>

<style scoped>
.frontend-run-control {
  align-items: center;
  display: flex;
  gap: 6px;
}

.frontend-run-status {
  display: flex;
  gap: 4px;
}

.status-dot {
  border: 1.5px solid var(--border-color);
  border-radius: 50%;
  height: 8px;
  opacity: 0.35;
  width: 8px;
}

.status-dot:first-child {
  border-color: var(--success-color);
}

.status-dot:last-child {
  border-color: var(--danger-color);
}

.status-dot.is-success {
  background: var(--success-color);
  opacity: 1;
}

.status-dot.is-failed {
  background: var(--danger-color);
  opacity: 1;
}

.frontend-run-mode {
  flex: 1;
  min-width: 0;
  position: relative;
}

.frontend-run-mode__trigger,
.frontend-run-mode__item {
  align-items: center;
  border: 1px solid var(--border-color);
  color: var(--text-primary);
  display: flex;
  font-size: 11px;
  gap: 6px;
  width: 100%;
}

.frontend-run-mode__trigger {
  background: var(--bg-secondary);
  border-radius: 6px;
  font-weight: 600;
  padding: 5px 8px;
}

.frontend-run-mode__trigger:disabled,
.frontend-run-button:disabled {
  cursor: not-allowed;
  opacity: 0.5;
}

.frontend-run-mode__menu {
  background: var(--bg-elevated);
  border: 1px solid var(--border-color);
  border-radius: 8px;
  bottom: calc(100% + 4px);
  box-shadow: var(--shadow-popover);
  left: 0;
  padding: 4px;
  position: absolute;
  right: 0;
  z-index: 50;
}

.frontend-run-mode__item {
  background: transparent;
  border: 0;
  border-radius: 5px;
  padding: 6px 8px;
}

.frontend-run-mode__item:hover {
  background: var(--bg-primary);
}

.frontend-run-mode__item.is-active {
  background: var(--accent-action);
  color: var(--accent-text);
}

.frontend-run-button {
  align-items: center;
  background: var(--accent-action);
  border: 0;
  border-radius: 6px;
  color: var(--accent-text);
  display: flex;
  height: 30px;
  justify-content: center;
  width: 30px;
}

.frontend-run-button:hover:not(:disabled) {
  background: var(--accent-action-hover);
}

.mode-menu-enter-active,
.mode-menu-leave-active {
  transition:
    opacity 0.15s ease-out,
    transform 0.15s ease-out;
}

.mode-menu-enter-from,
.mode-menu-leave-to {
  opacity: 0;
  transform: translateY(4px) scale(0.97);
}

.frontend-run-footer--compact {
  padding: 4px;
  border-inline-end: 1px solid var(--border-color);
}

.frontend-run-footer--compact .frontend-run-control {
  gap: 3px;
}

.frontend-run-footer--compact .frontend-run-mode__trigger {
  padding: 4px 2px;
  gap: 0;
}

.frontend-run-footer--compact .frontend-run-mode__trigger > i:first-child {
  display: none;
}

.frontend-run-footer--compact .frontend-run-mode__trigger > i:last-child {
  margin-inline: auto;
}

.frontend-run-footer--compact .frontend-run-mode__menu {
  min-width: 9rem;
  right: auto;
}
</style>
