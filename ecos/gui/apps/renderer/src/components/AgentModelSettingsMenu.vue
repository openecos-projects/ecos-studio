<template>
  <div ref="rootRef" class="model-settings" @keydown.esc.stop.prevent="close">
    <button
      ref="triggerRef"
      type="button"
      class="model-settings__trigger"
      :aria-expanded="open"
      aria-haspopup="dialog"
      :disabled="disabled || !settings"
      :title="triggerLabel"
      @click="toggle"
    >
      <span class="model-settings__model">{{ compactModelName }}</span>
      <span v-if="settings" class="model-settings__effort">{{ effortLabel }}</span>
      <i class="ri-arrow-up-s-line" aria-hidden="true"></i>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="popoverRef"
        class="model-settings__popover"
        :style="popoverStyle"
        role="dialog"
        :aria-label="t('agentModelSettings')"
        @keydown.esc.stop.prevent="close"
      >
        <div
          v-for="section in sections"
          :key="section.key"
          class="model-settings__entry"
          @pointerenter="showFlyout(section.key, $event)"
          @focusin="showFlyout(section.key, $event)"
        >
          <button
            type="button"
            class="model-settings__row"
            aria-haspopup="menu"
            :aria-expanded="activeFlyout === section.key"
            @click="openFlyout(section.key, $event)"
          >
            <span>{{ section.label }}</span>
            <strong>{{ section.current }}</strong>
            <i class="ri-arrow-right-s-line" aria-hidden="true"></i>
          </button>
        </div>

        <p v-if="error" class="model-settings__error" role="status">{{ error }}</p>

        <div
          v-if="profiles?.length"
          class="model-settings__source"
          role="radiogroup"
          :aria-label="t('modelSource')"
        >
          <p class="model-settings__source-label">{{ t('modelSource') }}</p>
          <div class="model-settings__source-options">
            <button
              v-for="profile in profiles"
              :key="profile.id"
              type="button"
              class="model-settings__source-option"
              role="radio"
              :aria-checked="activeProfileId === profile.id"
              :class="{
                'model-settings__source-option--active': activeProfileId === profile.id,
              }"
              :disabled="busy"
              @click="selectSource(profile.id)"
            >
              {{ displayModelProfileName(profile) }}
            </button>
          </div>
          <button
            type="button"
            class="model-settings__configure"
            @click="openApiConfig()"
          >
            {{ t('manageModelProfiles') }}
          </button>
        </div>
      </div>
    </Teleport>

    <Teleport to="body">
      <div
        v-if="activeSection"
        ref="flyoutRef"
        class="model-settings__flyout"
        :class="`model-settings__flyout--${activeSection.key}`"
        :style="flyoutStyle"
        role="menu"
        :aria-label="activeSection.label"
        @keydown.esc.stop.prevent="close"
      >
        <button
          v-for="option in activeSection.options"
          :key="option.value"
          type="button"
          class="model-settings__option"
          role="menuitemradio"
          :aria-checked="option.selected"
          :disabled="busy"
          @click="select(option.value)"
        >
          <i
            :class="option.selected ? 'ri-check-line' : 'model-settings__check-space'"
            aria-hidden="true"
          ></i>
          <span>{{ option.label }}</span>
        </button>
      </div>
    </Teleport>
  </div>
</template>

<script setup lang="ts">
import { displayModelProfileName } from './agentProfileDisplay'
import { useI18n, type MessageKey } from '@/i18n'
import { computed, nextTick, onMounted, onUnmounted, ref } from 'vue'
import type {
  DesktopAgentModelSettings,
  DesktopAgentReasoningEffort,
  DesktopAgentSetModelSettingsRequest,
  DesktopModelProfile,
} from '@ecos-studio/shared'

const { t } = useI18n()

const props = defineProps<{
  busy?: boolean
  disabled?: boolean
  error?: string
  settings?: DesktopAgentModelSettings
  profiles?: DesktopModelProfile[]
  activeProfileId?: string
}>()
const emit = defineEmits<{
  update: [
    settings: Pick<DesktopAgentSetModelSettingsRequest, 'model' | 'reasoningEffort'>,
  ]
  'select-profile': [profileId: string]
  configure: []
}>()

const rootRef = ref<HTMLElement | null>(null)
const triggerRef = ref<HTMLButtonElement | null>(null)
const popoverRef = ref<HTMLElement | null>(null)
const flyoutRef = ref<HTMLElement | null>(null)
const open = ref(false)
const activeFlyout = ref<'model' | 'effort' | null>(null)
const popoverStyle = ref<{
  left: string
  top: string
  visibility: 'hidden' | 'visible'
}>({ left: '0px', top: '0px', visibility: 'hidden' })
const flyoutStyle = ref<{
  left: string
  top: string
  visibility: 'hidden' | 'visible'
}>({ left: '0px', top: '0px', visibility: 'hidden' })
const effortNames: Record<DesktopAgentReasoningEffort, MessageKey> = {
  minimal: 'reasoningMinimal',
  low: 'reasoningLow',
  medium: 'reasoningMedium',
  high: 'reasoningHigh',
  xhigh: 'reasoningExtraHigh',
}
const effortLabel = computed(() =>
  props.settings ? t(effortNames[props.settings.reasoningEffort]) : '',
)
const compactModelName = computed(() => props.settings?.displayName ?? t('model'))
const triggerLabel = computed(() =>
  props.settings
    ? t('modelReasoningLabel', {
        model: props.settings.displayName,
        effort: effortLabel.value,
      })
    : t('modelSettingsUnavailable'),
)
const currentModel = computed(() =>
  props.settings?.models.find((model) => model.model === props.settings?.model),
)
const sections = computed(() => [
  {
    current: props.settings?.displayName ?? '',
    key: 'model' as const,
    label: t('model'),
    options: (props.settings?.models ?? []).map((model) => ({
      label: model.displayName,
      selected: model.model === props.settings?.model,
      value: model.model,
    })),
  },
  {
    current: effortLabel.value,
    key: 'effort' as const,
    label: t('reasoning'),
    options: (currentModel.value?.supportedReasoningEfforts ?? []).map((effort) => ({
      label: t(effortNames[effort]),
      selected: effort === props.settings?.reasoningEffort,
      value: effort,
    })),
  },
])
const activeSection = computed(() =>
  sections.value.find((section) => section.key === activeFlyout.value),
)

function positionPopover(): void {
  const trigger = triggerRef.value
  const popover = popoverRef.value
  if (!trigger || !popover) return
  const anchorRect = trigger.getBoundingClientRect()
  const gap = 8
  const margin = 12
  const width = popover.offsetWidth
  const height = popover.offsetHeight
  const maxLeft = Math.max(margin, window.innerWidth - width - margin)
  const left = Math.max(margin, Math.min(anchorRect.right - width, maxLeft))
  const above = anchorRect.top - gap - height
  const top = Math.max(
    margin,
    Math.min(
      above >= margin ? above : anchorRect.bottom + gap,
      window.innerHeight - height - margin,
    ),
  )
  popoverStyle.value = { left: `${left}px`, top: `${top}px`, visibility: 'visible' }
}

async function showFlyout(key: 'model' | 'effort', event: Event): Promise<void> {
  const anchor = event.currentTarget as HTMLElement
  const anchorRect = anchor.getBoundingClientRect()
  activeFlyout.value = key
  flyoutStyle.value = { left: '0px', top: '0px', visibility: 'hidden' }
  await nextTick()
  if (activeFlyout.value !== key || !flyoutRef.value) return
  const gap = 6
  const margin = 12
  const width = flyoutRef.value.offsetWidth
  const height = flyoutRef.value.offsetHeight
  let left = anchorRect.left - width - gap
  if (left < margin) left = anchorRect.right + gap
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin))
  const top = Math.max(
    margin,
    Math.min(anchorRect.top - 4, window.innerHeight - height - margin),
  )
  flyoutStyle.value = { left: `${left}px`, top: `${top}px`, visibility: 'visible' }
}

async function openFlyout(key: 'model' | 'effort', event: Event): Promise<void> {
  await showFlyout(key, event)
  flyoutRef.value?.querySelector<HTMLButtonElement>('.model-settings__option')?.focus()
}

async function toggle(): Promise<void> {
  activeFlyout.value = null
  if (open.value) {
    open.value = false
    return
  }
  open.value = true
  popoverStyle.value = { left: '0px', top: '0px', visibility: 'hidden' }
  await nextTick()
  positionPopover()
}

function close(): void {
  open.value = false
  activeFlyout.value = null
  triggerRef.value?.focus()
}

function select(value: string): void {
  if (activeFlyout.value === 'model') emit('update', { model: value })
  else emit('update', { reasoningEffort: value as DesktopAgentReasoningEffort })
  close()
}

function selectSource(profileId: string): void {
  emit('select-profile', profileId)
  close()
}

function openApiConfig(): void {
  emit('configure')
  close()
}

function onDocumentPointerDown(event: PointerEvent): void {
  const target = event.target as Node
  if (
    open.value &&
    !rootRef.value?.contains(target) &&
    !popoverRef.value?.contains(target) &&
    !flyoutRef.value?.contains(target)
  ) {
    close()
  }
}

function onViewportChange(): void {
  if (open.value) positionPopover()
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('scroll', onViewportChange, true)
  window.addEventListener('resize', onViewportChange)
})
onUnmounted(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('scroll', onViewportChange, true)
  window.removeEventListener('resize', onViewportChange)
})
</script>

<style scoped>
.model-settings {
  position: relative;
  min-width: 0;
  margin-left: auto;
}

.model-settings__trigger {
  display: inline-flex;
  max-width: 15rem;
  height: 1.75rem;
  align-items: center;
  gap: 0.3rem;
  padding: 0 0.45rem;
  border: 0;
  border-radius: 999px;
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: 0.6875rem;
  cursor: pointer;
}

.model-settings__trigger:hover:not(:disabled),
.model-settings__trigger[aria-expanded='true'] {
  background: color-mix(in srgb, var(--bg-secondary) 75%, transparent);
  color: var(--text-primary);
}

.model-settings__trigger:focus-visible,
.model-settings__row:focus-visible,
.model-settings__option:focus-visible {
  outline: 2px solid color-mix(in srgb, var(--accent-color) 55%, transparent);
  outline-offset: 1px;
}

.model-settings__trigger:disabled {
  cursor: not-allowed;
  opacity: 0.55;
}

.model-settings__model {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-settings__effort {
  flex: 0 0 auto;
}

.model-settings__popover {
  position: fixed;
  z-index: 900;
  width: min(18rem, calc(100vw - 1.5rem));
  max-height: calc(100vh - 1.5rem);
  overflow-y: auto;
  padding: 0.3rem;
  border: 1px solid var(--border-color);
  border-radius: 1.25rem;
  background: var(--bg-secondary);
  box-shadow: 0 0.75rem 2rem color-mix(in srgb, var(--text-primary) 16%, transparent);
}

.model-settings__row,
.model-settings__option {
  display: grid;
  width: 100%;
  min-height: 2rem;
  align-items: center;
  border: 0;
  border-radius: 0.9rem;
  background: transparent;
  color: var(--text-primary);
  font: inherit;
  font-size: 0.75rem;
  text-align: left;
  cursor: pointer;
}

.model-settings__entry {
  position: relative;
}

.model-settings__row {
  grid-template-columns: minmax(0, 1fr) auto 1rem;
  gap: 0.5rem;
  padding: 0 0.5rem;
}

.model-settings__row strong {
  min-width: 0;
  overflow: hidden;
  color: var(--text-secondary);
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.model-settings__option {
  grid-template-columns: 1rem minmax(0, 1fr);
  gap: 0.4rem;
  padding: 0 0.5rem;
}

.model-settings__row:hover,
.model-settings__row[aria-expanded='true'],
.model-settings__option:hover:not(:disabled) {
  background: color-mix(in srgb, var(--bg-tertiary) 70%, var(--bg-primary));
}

.model-settings__option:disabled {
  cursor: wait;
  opacity: 0.6;
}

.model-settings__check-space {
  width: 1rem;
}

.model-settings__flyout {
  position: fixed;
  z-index: 1000;
  max-height: 18rem;
  overflow-y: auto;
  padding: 0.35rem;
  border: 1px solid var(--border-color);
  border-radius: 1.25rem;
  background: var(--bg-secondary);
  box-shadow: 0 0.75rem 2rem color-mix(in srgb, var(--text-primary) 16%, transparent);
}

.model-settings__flyout--model {
  width: min(22rem, calc(100vw - 3rem));
}

.model-settings__flyout--effort {
  width: min(15rem, calc(100vw - 3rem));
}

.model-settings__error {
  margin: 0.3rem 0.45rem 0.2rem;
  color: var(--danger-color);
  font-size: 0.6875rem;
  line-height: 1.4;
}

.model-settings__source {
  margin-top: 0.4rem;
  padding: 0.45rem 0.45rem 0.3rem;
  border-top: 1px solid var(--border-color);
}

.model-settings__source-label {
  margin: 0 0 0.3rem;
  color: var(--text-secondary);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.3;
}

.model-settings__source-options {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 0.25rem;
}

.model-settings__source-option {
  min-width: 0;
  padding: 0.3rem 0.4rem;
  border: 1px solid var(--border-color);
  border-radius: 0.375rem;
  background: var(--bg-primary);
  color: var(--text-secondary);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.3;
  overflow-wrap: anywhere;
  text-align: left;
  white-space: normal;
}

.model-settings__source-option--active {
  border-color: color-mix(in srgb, var(--accent-color) 45%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-primary));
  color: var(--text-primary);
}

.model-settings__source-option:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.model-settings__configure {
  width: 100%;
  margin-top: 0.35rem;
  padding: 0.25rem 0.4rem;
  border: 0;
  border-radius: 0.375rem;
  background: transparent;
  color: var(--text-secondary);
  font-size: 0.6875rem;
  font-weight: 500;
  line-height: 1.3;
  text-align: left;
  cursor: pointer;
}

.model-settings__configure:hover {
  background: color-mix(in srgb, var(--bg-secondary) 75%, transparent);
  color: var(--text-primary);
}

@media (max-width: 640px) {
  .model-settings__trigger {
    max-width: 10rem;
  }
}
</style>
