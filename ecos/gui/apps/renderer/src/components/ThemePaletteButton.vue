<template>
  <button
    ref="trigger"
    type="button"
    class="theme-palette-btn"
    :title="t('themePalette')"
    :aria-label="t('themePalette')"
    aria-haspopup="dialog"
    :aria-expanded="open"
    :aria-controls="open ? popoverId : undefined"
    @click="togglePopover"
  >
    <i class="ri-palette-line" aria-hidden="true"></i>
    <span class="palette-indicator" aria-hidden="true"></span>
  </button>

  <Teleport to="body">
    <section
      v-if="open"
      :id="popoverId"
      ref="popover"
      class="theme-palette-popover surface-popover"
      role="dialog"
      :aria-label="t('themePalette')"
      :style="position"
    >
      <div class="theme-mode-picker tab-strip" role="group" :aria-label="t('themeMode')">
        <button
          v-for="option in modes"
          :key="option"
          type="button"
          :aria-pressed="mode === option"
          @click="selectMode(option)"
        >
          <i
            :class="option === 'dark' ? 'ri-moon-line' : 'ri-sun-line'"
            aria-hidden="true"
          ></i>
          {{ t(option === 'dark' ? 'themeDark' : 'themeLight') }}
        </button>
      </div>

      <div class="theme-preset-list" role="group" :aria-label="t('themePalette')">
        <button
          v-for="(preset, id) in THEME_PRESETS"
          :key="id"
          type="button"
          class="theme-preset-card"
          :data-theme-option="id"
          :aria-pressed="activeId === id"
          @click="themeStore.setThemePreset?.(id)"
        >
          <span
            class="preset-swatch"
            :style="swatchStyle(preset.preview)"
            aria-hidden="true"
          >
            <span class="swatch-canvas"></span>
            <span class="swatch-card"></span>
            <span class="swatch-accent"></span>
          </span>
          <span class="preset-label">
            <span class="preset-name">{{ t(`themePreset-${id}-${mode}`) }}</span>
            <span class="preset-tagline">{{
              t(`themePreset-${id}-${mode}-tagline`)
            }}</span>
          </span>
          <i
            v-if="activeId === id"
            class="ri-check-line preset-check"
            aria-hidden="true"
          ></i>
        </button>
      </div>
    </section>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, ref, useId } from 'vue'
import { useI18n } from '@/i18n'
import { useThemeStore } from '@/stores/themeStore'
import {
  DEFAULT_THEME_PRESET,
  THEME_PRESETS,
  type ThemePresetDefinition,
} from '@/styles/themePresets'

const overlayEvent = 'ecos-topbar-overlay-open'
const overlayName = 'theme-palette'
const modes = ['dark', 'light'] as const
const { t } = useI18n()
const themeStore = useThemeStore()
const mode = computed(() => (themeStore.themeName === 'dark' ? 'dark' : 'light'))
const activeId = computed(() => themeStore.themePreset ?? DEFAULT_THEME_PRESET)
const popoverId = useId()
const open = ref(false)
let restoreKeyboardFocus = false
const trigger = ref<HTMLButtonElement | null>(null)
const popover = ref<HTMLElement | null>(null)
const position = ref({ top: '0px', right: '8px' })

function selectMode(option: (typeof modes)[number]): void {
  if (option === mode.value) return
  if (themeStore.setTheme) themeStore.setTheme(option)
  else themeStore.toggleTheme?.()
}

function swatchStyle(preview: ThemePresetDefinition['preview']) {
  const { background, surface, accent } = preview[mode.value]
  return {
    '--swatch-bg': background,
    '--swatch-surface': surface,
    '--swatch-accent': accent,
  }
}

function updatePosition(): void {
  if (!open.value || !trigger.value) return
  const { bottom, right } = trigger.value.getBoundingClientRect()
  const margin = 8
  const width = Math.min(304, window.innerWidth - margin * 2)
  position.value = {
    top: `${bottom + 6}px`,
    right: `${Math.max(margin, Math.min(window.innerWidth - right, window.innerWidth - width - margin))}px`,
  }
}

async function togglePopover(event: MouseEvent): Promise<void> {
  open.value = !open.value
  if (!open.value) return
  restoreKeyboardFocus = event.detail === 0
  updatePosition()
  document.dispatchEvent(new CustomEvent(overlayEvent, { detail: overlayName }))
  await nextTick()
  popover.value?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus()
}

function closeOnOutside(event: MouseEvent): void {
  if (!(event.target instanceof Node)) return
  if (!trigger.value?.contains(event.target) && !popover.value?.contains(event.target)) {
    open.value = false
  }
}

function closeOnEscape(event: KeyboardEvent): void {
  if (!open.value) return
  if (event.key === 'Tab') restoreKeyboardFocus = true
  if (event.key !== 'Escape') return
  open.value = false
  if (restoreKeyboardFocus) trigger.value?.focus()
}

function closeForOverlay(event: Event): void {
  if ((event as CustomEvent<string>).detail !== overlayName) open.value = false
}

onMounted(() => {
  document.addEventListener('click', closeOnOutside, true)
  document.addEventListener('keydown', closeOnEscape)
  document.addEventListener(overlayEvent, closeForOverlay)
  window.addEventListener('resize', updatePosition)
})

onUnmounted(() => {
  document.removeEventListener('click', closeOnOutside, true)
  document.removeEventListener('keydown', closeOnEscape)
  document.removeEventListener(overlayEvent, closeForOverlay)
  window.removeEventListener('resize', updatePosition)
})
</script>

<style scoped>
.theme-palette-btn {
  position: relative;
  display: grid;
  place-items: center;
  width: 36px;
  height: 100%;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 16px;
}

.theme-palette-btn:hover,
.theme-palette-btn[aria-expanded='true'] {
  background: var(--hover-bg);
  color: var(--text-primary);
}

.palette-indicator {
  position: absolute;
  top: calc(50% + 3px);
  left: calc(50% + 4px);
  width: 7px;
  height: 7px;
  border: 1px solid var(--topbar-bg);
  border-radius: 50%;
  background: var(--accent-color);
}

.theme-palette-popover {
  position: fixed;
  z-index: 1000;
  width: min(304px, calc(100vw - 16px));
  max-height: calc(100dvh - 52px);
  overflow: auto;
  padding: 12px;
}

.theme-mode-picker {
  display: flex;
}

.theme-mode-picker button {
  flex: 1 1 0;
  min-height: 27px;
  padding: 3px 4px;
  cursor: pointer;
  font-size: 12px;
  white-space: nowrap;
}

.theme-mode-picker {
  margin-bottom: 9px;
}

.theme-preset-list {
  display: grid;
  gap: 4px;
}

.theme-preset-card {
  display: flex;
  align-items: center;
  width: 100%;
  min-width: 0;
  gap: 11px;
  padding: 5px 7px;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}

.theme-preset-card:hover {
  background: var(--hover-bg);
}

.theme-preset-card[aria-pressed='true'] {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}

.theme-palette-btn:focus-visible,
.theme-mode-picker button:focus-visible,
.theme-preset-card:focus-visible {
  outline: 2px solid var(--accent-color);
  outline-offset: -2px;
}

.theme-palette-btn:focus:not(:focus-visible) {
  outline: none;
}

.preset-swatch {
  display: flex;
  flex: 0 0 auto;
  gap: 3px;
}

.preset-swatch > span {
  width: 12px;
  height: 12px;
  border: 1px solid var(--border-strong);
  border-radius: 3px;
}

.swatch-canvas {
  background: var(--swatch-bg);
}

.swatch-card {
  background: var(--swatch-surface);
}

.swatch-accent {
  background: var(--swatch-accent);
}

.preset-label {
  display: grid;
  flex: 1;
}

.preset-name {
  font-size: 12px;
  font-weight: 650;
}

.preset-tagline {
  color: var(--text-muted);
  font-size: 11px;
}

.preset-check {
  color: var(--accent-ink);
  font-size: 16px;
}
</style>
