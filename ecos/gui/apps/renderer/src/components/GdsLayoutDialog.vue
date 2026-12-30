<script setup lang="ts">
import Dialog from 'primevue/dialog'
import { computed, ref, watch } from 'vue'
import { useI18n } from '@/i18n'
import { getOptionalDesktopApi } from '@/platform/desktop'
import {
  findStepGdsStatus,
  launchGdsView,
  type GdsViewToast,
  type StepGdsUnavailableReason,
} from '@/composables/useGdsViewLaunch'

const props = defineProps<{
  visible: boolean
  workspacePath?: string
  showToast: (toast: GdsViewToast) => void
}>()

const emit = defineEmits<{
  close: []
}>()

const { locale } = useI18n()
const label = (en: string, zh: string) => (locale.value === 'zh-CN' ? zh : en)

const loadingHarden = ref(false)
const opening = ref(false)
const hardenGdsPath = ref<string | null>(null)
const hardenUnavailableReason = ref<StepGdsUnavailableReason | null>(null)
const errorMessage = ref('')

const hardenFileName = computed(() => {
  if (!hardenGdsPath.value) return ''
  const parts = hardenGdsPath.value.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] ?? hardenGdsPath.value
})

async function refreshHardenGds() {
  errorMessage.value = ''
  const path = props.workspacePath
  if (!path) {
    hardenGdsPath.value = null
    hardenUnavailableReason.value = 'not_found'
    return
  }
  loadingHarden.value = true
  try {
    const result = await findStepGdsStatus(path, 'harden')
    hardenGdsPath.value = result.gdsPath
    hardenUnavailableReason.value = result.unavailableReason
    if (result.unavailableReason === 'error' && result.errorMessage) {
      errorMessage.value = result.errorMessage
    }
  } catch (error) {
    hardenGdsPath.value = null
    hardenUnavailableReason.value = 'error'
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    loadingHarden.value = false
  }
}

watch(
  () => [props.visible, props.workspacePath] as const,
  ([visible]) => {
    if (visible) void refreshHardenGds()
  },
  { immediate: true },
)

async function openHardenGds() {
  if (opening.value || !props.workspacePath || !hardenGdsPath.value) return
  opening.value = true
  errorMessage.value = ''
  try {
    const ok = await launchGdsView(
      {
        gdsPath: hardenGdsPath.value,
        workspacePath: props.workspacePath,
        step: 'harden',
      },
      { showToast: props.showToast },
    )
    if (ok) emit('close')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    opening.value = false
  }
}

async function pickAndOpenAnyGds() {
  if (opening.value) return
  const api = getOptionalDesktopApi()
  if (!api) return
  errorMessage.value = ''
  opening.value = true
  try {
    const picked = await api.dialog.pickFiles({
      title: label(
        'Select a GDS layout file to open in KLayout',
        '选择要在 KLayout 中打开的 GDS 版图文件',
      ),
      filters: [
        {
          name: label('GDS / OASIS Layout', 'GDS / OASIS 版图'),
          extensions: ['gds', 'gds.gz', 'gds2', 'oas', 'oas.gz'],
        },
      ],
    })
    const selectedPath = picked?.[0]
    if (!selectedPath) return
    const ok = await launchGdsView(
      { gdsPath: selectedPath },
      { showToast: props.showToast },
    )
    if (ok) emit('close')
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : String(error)
  } finally {
    opening.value = false
  }
}
</script>

<template>
  <Dialog
    :visible="visible"
    modal
    :draggable="false"
    :header="label('GDS Layout (KLayout)', 'GDS 版图（KLayout）')"
    :style="{ width: 'min(34rem, 94vw)' }"
    @update:visible="(next) => !next && emit('close')"
  >
    <div class="gds-dialog-body">
      <section class="gds-option-card">
        <div class="gds-option-header">
          <i class="ri-stack-line" aria-hidden="true" />
          <strong>{{ label('Harden Stage GDS', 'Harden 阶段 GDS') }}</strong>
        </div>
        <p v-if="loadingHarden" class="gds-option-hint" role="status">
          {{ label('Locating Harden GDS output…', '正在查找 Harden 阶段 GDS 输出…') }}
        </p>
        <p v-else-if="hardenGdsPath" class="gds-option-path" :title="hardenGdsPath">
          <code>{{ hardenFileName }}</code>
        </p>
        <p
          v-else-if="hardenUnavailableReason === 'bridge_unavailable'"
          class="gds-option-hint"
        >
          {{
            label(
              'Desktop KLayout bridge is not loaded in this running Electron session. Restart ECOS Studio (or pnpm run dev) to enable GDS Layout.',
              '当前 Electron 进程尚未加载新的 KLayout 接口。请重启 ECOS Studio（或重新启动 pnpm run dev）后再打开 GDS 版图。',
            )
          }}
        </p>
        <p v-else class="gds-option-hint">
          {{
            label(
              'No Harden GDS output found yet in this workspace. Run Harden first or choose any GDS file below.',
              '当前工作区尚未生成 Harden 阶段 GDS 文件。请先完成 Harden 步骤，或在下方自由选择任意 GDS 文件。',
            )
          }}
        </p>
        <button
          type="button"
          class="gds-btn gds-btn-primary"
          :disabled="opening || loadingHarden || !hardenGdsPath"
          @click="openHardenGds"
        >
          <i class="ri-external-link-line" aria-hidden="true" />
          {{ label('Open Harden GDS in KLayout', '快速打开 Harden 阶段 GDS') }}
        </button>
      </section>

      <section class="gds-option-card">
        <div class="gds-option-header">
          <i class="ri-folder-open-line" aria-hidden="true" />
          <strong>{{ label('Open Any GDS File', '自由打开任意 GDS 文件') }}</strong>
        </div>
        <p class="gds-option-hint">
          {{
            label(
              'Choose any .gds, .gds.gz, .gds2, or .oas layout file on disk to inspect in KLayout.',
              '从本地选择任意 .gds、.gds.gz、.gds2 或 .oas 版图文件并在 KLayout 中查看。',
            )
          }}
        </p>
        <button
          type="button"
          class="gds-btn"
          :disabled="opening"
          @click="pickAndOpenAnyGds"
        >
          <i class="ri-file-search-line" aria-hidden="true" />
          {{ label('Choose GDS File…', '选择 GDS 文件…') }}
        </button>
      </section>

      <p v-if="errorMessage" class="gds-error" role="alert">{{ errorMessage }}</p>

      <footer class="gds-dialog-footer">
        <button type="button" class="gds-btn" @click="emit('close')">
          {{ label('Close', '关闭') }}
        </button>
      </footer>
    </div>
  </Dialog>
</template>

<style scoped>
.gds-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 12px;
}
.gds-option-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}
.gds-option-header {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--text-primary);
  font-size: 13px;
}
.gds-option-header i {
  color: var(--accent-ink);
}
.gds-option-hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.45;
}
.gds-option-path {
  margin: 0;
  font-size: 12px;
  color: var(--text-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gds-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  align-self: flex-start;
  padding: 6px 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 500;
  cursor: pointer;
}
.gds-btn:hover:not(:disabled) {
  border-color: var(--accent-color);
}
.gds-btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}
.gds-btn-primary {
  border-color: var(--accent-action);
  background: var(--accent-action);
  color: var(--accent-text);
}
.gds-error {
  margin: 0;
  color: var(--error-color);
  font-size: 12px;
}
.gds-dialog-footer {
  display: flex;
  justify-content: flex-end;
}
</style>
