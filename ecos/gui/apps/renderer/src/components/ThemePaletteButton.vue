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
      class="theme-palette-popover glass-popover"
      role="dialog"
      :aria-label="t('themePalette')"
      :style="position"
    >
      <div class="theme-mode-picker" role="group" :aria-label="t('themeMode')">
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
            <span></span>
          </span>
          <span class="preset-label">
            <span class="preset-name">{{ t(`themePreset-${id}-${mode}`) }}</span>
            <span class="preset-tagline">{{ t(`themePreset-${id}-tagline`) }}</span>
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
  const dark = mode.value === 'dark'
  return {
    '--swatch-bg': dark ? preview.darkBg : preview.lightBg,
    '--swatch-surface': dark ? preview.darkSurface : preview.lightSurface,
    '--swatch-accent': dark ? preview.darkAccent : preview.lightAccent,
  }
}

function updatePosition(): void {
  if (!open.value || !trigger.value) return
  const { bottom, right } = trigger.value.getBoundingClientRect()
  const margin = 8
  const width = Math.min(300, window.innerWidth - margin * 2)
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
  width: min(300px, calc(100vw - 16px));
  max-height: calc(100dvh - 52px);
  overflow: auto;
  border-radius: 10px;
  padding: 8px;
}

.theme-mode-picker {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 4px;
  margin-bottom: 8px;
  padding: 3px;
  border: 1px solid var(--border-subtle);
  border-radius: 7px;
  background: var(--bg-tertiary);
}

.theme-mode-picker button {
  padding: 4px 8px;
  border: 1px solid transparent;
  border-radius: 5px;
  color: var(--text-secondary);
  cursor: pointer;
  font-size: 12px;
}

.theme-mode-picker button[aria-pressed='true'] {
  border-color: var(--border-color);
  background: var(--bg-elevated);
  color: var(--text-primary);
  box-shadow: var(--shadow-card);
}

.theme-preset-list {
  display: grid;
  gap: 4px;
}

.theme-preset-card {
  display: flex;
  align-items: center;
  width: 100%;
  gap: 9px;
  padding: 6px 8px;
  border: 1px solid var(--border-subtle);
  border-radius: 6px;
  background: var(--bg-secondary);
  cursor: pointer;
  text-align: left;
}

.theme-preset-card:hover,
.theme-mode-picker button:hover {
  background: var(--hover-bg);
  color: var(--text-primary);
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
  flex: 0 0 36px;
  display: grid;
  place-items: center;
  height: 28px;
  border: 1px solid var(--border-strong);
  border-radius: 5px;
  background: var(--swatch-bg);
}

.preset-swatch span {
  width: 22px;
  height: 16px;
  border: 1px solid color-mix(in srgb, var(--swatch-accent) 35%, transparent);
  border-left: 5px solid var(--swatch-accent);
  border-radius: 3px;
  background: var(--swatch-surface);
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
  color: var(--text-secondary);
  font-size: 11px;
}

.preset-check {
  color: var(--accent-color);
  font-size: 16px;
}
</style>
