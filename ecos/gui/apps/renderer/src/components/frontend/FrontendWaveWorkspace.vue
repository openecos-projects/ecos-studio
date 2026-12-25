<template>
  <div class="frontend-workspace wave-workspace-clean">
    <section class="wave-workspace-layout" :class="{ collapsed: !listVisible }">
      <aside v-show="listVisible" class="wave-list">
        <button
          v-for="item in waveItems"
          :key="item.path"
          type="button"
          class="wave-row"
          :class="{ active: activeWaveform?.path === item.path }"
          :title="item.path"
          @click="$emit('select-waveform', item)"
        >
          <i class="ri-pulse-line"></i>
          <span>
            <strong>{{ item.caseName || fileName(item.path) }}</strong>
            <small>{{ shortPath(item.path) }}</small>
          </span>
        </button>
        <div v-if="waveItems.length === 0" class="empty-panel compact">
          <i class="ri-pulse-line"></i>
          <span>{{ ui('No waveform files found.') }}</span>
        </div>
      </aside>

      <section ref="panel" class="wave-viewer-panel">
        <div class="wave-header">
          <button
            v-if="!fullscreen"
            type="button"
            class="text-action"
            :aria-expanded="listVisible"
            :aria-label="listLabel"
            :title="listLabel"
            @click="listVisible = !listVisible"
          >
            <i class="ri-side-bar-line" aria-hidden="true"></i>
          </button>
          <div v-if="activeWaveform" class="wave-title">
            <i class="ri-pulse-line"></i>
            <div>
              <strong>{{
                activeWaveform.caseName || fileName(activeWaveform.path) || 'Waveform'
              }}</strong>
              <span data-user-content :title="activeWaveform.path">{{
                activeWaveform.path
              }}</span>
            </div>
          </div>
          <div class="wave-actions">
            <button
              type="button"
              class="text-action"
              v-if="!fullscreen"
              :aria-label="t('frontendSrcWaveSplit')"
              :title="t('frontendSrcWaveSplit')"
              :aria-pressed="split"
              @click="$emit('toggle-split')"
            >
              <i class="ri-layout-column-line" aria-hidden="true" />
              <span>{{ t('frontendSrcWaveSplit') }}</span>
            </button>
            <button
              type="button"
              class="text-action"
              :disabled="!activeWaveform"
              :title="t('frontendReloadWaveViewer')"
              :aria-label="t('frontendReloadWaveViewer')"
              @click="manualReloadKey++"
            >
              <i class="ri-refresh-line" aria-hidden="true" />
            </button>
            <button
              v-if="activeWaveform"
              type="button"
              class="text-action"
              :aria-label="t('frontendOpenWaveExternal')"
              :title="t('frontendOpenWaveExternal')"
              @click="$emit('open-wave-external', activeWaveform.path)"
            >
              <i class="ri-external-link-line"></i>
              <span>{{ ui('Open') }}</span>
            </button>
            <button
              type="button"
              class="text-action"
              :disabled="!activeWaveform && !fullscreen"
              :title="fullscreenLabel"
              :aria-label="fullscreenLabel"
              @click="toggleFullscreen"
            >
              <i
                :class="fullscreen ? 'ri-fullscreen-exit-line' : 'ri-fullscreen-line'"
                aria-hidden="true"
              ></i>
            </button>
          </div>
        </div>
        <p v-if="fullscreenError" role="alert">{{ fullscreenError }}</p>
        <div v-if="activeWaveform" class="surfer-shell wave-surfer-shell">
          <iframe
            :key="`${props.viewerReloadKey ?? 0}:${manualReloadKey}`"
            ref="frameRef"
            class="surfer-frame"
            :title="ui('Surfer waveform viewer')"
            :src="surferViewerUrl"
            @load="$emit('frame-load')"
          ></iframe>
          <div
            v-if="waveStatusMessage"
            class="wave-status"
            :class="{ error: waveformError }"
          >
            <i
              :class="
                waveformError ? 'ri-error-warning-line' : 'ri-loader-4-line animate-spin'
              "
            ></i>
            <span>{{ waveStatusMessage }}</span>
          </div>
        </div>
        <div v-else class="empty-panel wave-empty">
          <i class="ri-pulse-line"></i>
          <span>{{ ui('Select a waveform from Wave.') }}</span>
        </div>
      </section>
    </section>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { useI18n } from '@/i18n'
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'

interface WaveSelection {
  path: string
  caseName?: string
}

const props = defineProps<{
  activeWaveform: WaveSelection | null
  surferViewerUrl: string
  viewerReloadKey?: number
  waveItems: WaveSelection[]
  waveStatusMessage: string
  waveformError: string
  fileName: (path: string) => string
  shortPath: (path: string) => string
  split?: boolean
}>()

const emit = defineEmits<{
  (event: 'frame-load'): void
  (event: 'toggle-split'): void
  (event: 'frame-change', frame: HTMLIFrameElement | null): void
  (event: 'open-wave-external', path: string): void
  (event: 'select-waveform', item: WaveSelection): void
}>()

const { t } = useI18n()
const listVisible = ref(true)
const listLabel = computed(() =>
  t(listVisible.value ? 'frontendHideWaveList' : 'frontendShowWaveList'),
)
const panel = ref<HTMLElement | null>(null)
const fullscreen = ref(false)
const fullscreenError = ref('')
const fullscreenLabel = computed(() =>
  t(fullscreen.value ? 'frontendExitWaveFullscreen' : 'frontendWaveFullscreen'),
)
function syncFullscreen() {
  fullscreen.value = !!panel.value && document.fullscreenElement === panel.value
}
async function toggleFullscreen() {
  fullscreenError.value = ''
  try {
    if (fullscreen.value) await document.exitFullscreen()
    else await panel.value?.requestFullscreen()
  } catch (error) {
    fullscreenError.value = error instanceof Error ? error.message : String(error)
  }
}
onMounted(() => document.addEventListener('fullscreenchange', syncFullscreen))
const manualReloadKey = ref(0)
const frameRef = ref<HTMLIFrameElement | null>(null)
const waveformError = computed(() => Boolean(props.waveformError))

watch(frameRef, (frame) => {
  emit('frame-change', frame)
})

onBeforeUnmount(() => {
  document.removeEventListener('fullscreenchange', syncFullscreen)
  emit('frame-change', null)
})
</script>

<style scoped>
.wave-workspace-clean {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  gap: 0;
  padding: 0;
  color: var(--text-primary);
  background: var(--bg-primary);
}

.wave-workspace-layout {
  display: grid;
  grid-template-columns: minmax(220px, 300px) minmax(0, 1fr);
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
}

.wave-workspace-layout.collapsed {
  grid-template-columns: minmax(0, 1fr);
}
.wave-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  min-height: 0;
  overflow: auto;
  padding: 10px;
  border-right: 1px solid var(--border-color);
  background: var(--bg-secondary);
}

.wave-row {
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  min-width: 0;
  padding: 9px;
  border: 1px solid transparent;
  border-radius: 8px;
  background: transparent;
  color: var(--text-primary);
  cursor: pointer;
  text-align: left;
}

.wave-row:hover,
.wave-row.active {
  border-color: var(--accent-ink);
  background: var(--accent-soft);
}

.wave-row i {
  flex-shrink: 0;
  color: var(--accent-ink);
  font-size: 16px;
}

.wave-row span {
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.wave-row strong,
.wave-row small {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wave-row strong {
  font-size: 12px;
}

.wave-row small {
  color: var(--text-secondary);
  font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, monospace;
  font-size: 10px;
}

.wave-viewer-panel {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--bg-primary);
}

.wave-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 9px 10px;
  border-bottom: 1px solid var(--border-color);
  background: var(--bg-secondary);
  flex-shrink: 0;
}

.wave-actions {
  flex-shrink: 0;
  display: flex;
  gap: 4px;
  margin-inline-start: auto;
}

.wave-title {
  flex: 1 1 0;
  overflow: hidden;
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.wave-title > i {
  flex-shrink: 0;
  color: var(--accent-ink);
  font-size: 18px;
}

.wave-title div {
  display: flex;
  flex: 1;
  flex-direction: column;
  min-width: 0;
}

.wave-title strong,
.wave-title span {
  display: block;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.wave-title strong {
  font-size: 12px;
}

.wave-title span {
  color: var(--text-secondary);
  font-family: 'JetBrains Mono', 'SF Mono', ui-monospace, monospace;
  font-size: 10px;
}

.text-action {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
  padding: 7px 10px;
  border: 0;
  border-radius: 7px;
  background: var(--accent-soft);
  color: var(--accent-ink);
  cursor: pointer;
}

.surfer-shell {
  position: relative;
  flex: 1;
  width: 100%;
  min-height: 0;
  background: var(--bg-primary);
}

.wave-surfer-shell {
  min-height: 0;
}

.surfer-frame {
  width: 100%;
  height: 100%;
  border: 0;
  background: var(--bg-primary);
}

.wave-status {
  position: absolute;
  inset: 12px auto auto 12px;
  display: inline-flex;
  align-items: center;
  gap: 7px;
  max-width: min(520px, calc(100% - 24px));
  padding: 8px 10px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  color: var(--text-secondary);
  font-size: 11px;
  box-shadow: 0 10px 24px rgba(0, 0, 0, 0.16);
}

.wave-status.error {
  color: var(--danger-color);
  border-color: rgba(239, 68, 68, 0.35);
}

.empty-panel {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  min-height: 120px;
  padding: 20px;
  color: var(--text-secondary);
}

.empty-panel.compact {
  min-height: 80px;
  font-size: 11px;
}

.wave-empty {
  height: 100%;
  border: 0;
  border-radius: 0;
}

.text-action[aria-pressed='true'],
.text-action:hover:not(:disabled) {
  box-shadow: inset 0 0 0 1px var(--accent-color);
}
.text-action:disabled {
  opacity: 0.5;
  cursor: default;
}
[role='alert'] {
  padding: 5px;
  color: var(--danger-color);
}
@container (max-width: 560px) {
  .wave-actions span,
  .wave-title span,
  .wave-title > i {
    display: none;
  }
  .wave-header {
    gap: 4px;
    padding: 6px;
  }
  .text-action {
    padding: 6px;
  }
}
@container (max-width: 900px) {
  .wave-workspace-layout {
    grid-template-columns: minmax(6rem, 23%) minmax(0, 1fr);
  }
}
</style>
