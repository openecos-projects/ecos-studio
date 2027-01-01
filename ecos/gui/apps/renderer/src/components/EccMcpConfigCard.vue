<template>
  <section
    v-if="status || checkFailed"
    class="ecc-mcp-card"
    aria-labelledby="ecc-mcp-title"
  >
    <div class="ecc-mcp-card__header">
      <h2 id="ecc-mcp-title">ECC MCP</h2>
      <span
        class="ecc-mcp-card__badge"
        :data-availability="status?.availability"
        role="status"
      >
        {{ status ? availabilityLabels[status.availability] : ui('Check failed') }}
      </span>
    </div>
    <p v-if="status?.launch" class="ecc-mcp-card__detail">
      ecos-agent {{ status.agentVersion }} ({{ status.launch.source
      }}{{ ui(') · Contract v') }}{{ status.contractMajor }}
      <br />
      {{ ui('ECC backend') }}
      {{
        status.backendAvailable
          ? status.eccVersion || 'detected (version unknown)'
          : 'unavailable'
      }}
      {{ ui('· Frontend') }} {{ status.frontendAvailable ? 'available' : 'unavailable' }}
    </p>
    <code v-if="status?.command" class="ecc-mcp-card__command">{{ status.command }}</code>
    <AgentSetup
      v-if="status"
      :status="status"
      :checking="checking"
      :hide-result="sharedPanel && ecosup.mode === 'ecosup'"
      @resources="emit('resources')"
    />
    <p
      v-if="
        (detailText &&
          !['missing_cli', 'prerequisites_missing'].includes(
            status?.availability ?? '',
          )) ||
        checkFailed
      "
      class="ecc-mcp-card__detail"
    >
      {{ checkFailed ? ui('Could not check ECC MCP availability.') : detailText }}
    </p>
    <div class="ecc-mcp-card__actions">
      <button type="button" :disabled="checking" @click="refreshStatus">
        {{ checking ? ui('Checking…') : ui('Recheck') }}
      </button>
      <button
        type="button"
        class="ecc-mcp-card__primary"
        :disabled="
          checking ||
          status?.availability !== 'ready' ||
          !status.prerequisitesReady ||
          !status.launch
        "
        @click="open = true"
      >
        {{ ui('Configure MCP…') }}
      </button>
    </div>

    <Dialog
      v-model:visible="open"
      modal
      :header="ui('Configure ECC MCP')"
      :draggable="false"
      :style="{ width: 'min(42rem, 94vw)' }"
    >
      <div class="ecc-mcp-config">
        <label class="ecc-mcp-config__field">
          Policy
          <select v-model="policy">
            <option value="read-only">{{ ui('Read only') }}</option>
            <option value="candidate">{{ ui('Candidate') }}</option>
            <option value="workspace-write">{{ ui('Workspace write') }}</option>
          </select>
        </label>
        <Tabs v-model:value="client" lazy>
          <TabList>
            <Tab v-for="item in clients" :key="item.id" :value="item.id">{{
              item.label
            }}</Tab>
          </TabList>
          <TabPanels>
            <TabPanel v-for="item in clients" :key="item.id" :value="item.id">
              <div v-if="snippet" class="ecc-mcp-config__preview">
                <div class="ecc-mcp-config__preview-header">
                  <code>{{ snippet.filename }}</code>
                  <button type="button" @click="copy(snippet.config, 'config')">
                    {{ ui('Copy') }}
                  </button>
                </div>
                <pre>{{ snippet.config }}</pre>
                <template v-if="snippet.installCommand">
                  <div class="ecc-mcp-config__preview-header">
                    <span>{{ ui('Install from a terminal') }}</span>
                    <button
                      type="button"
                      @click="copy(snippet.installCommand, 'command')"
                    >
                      {{ ui('Copy command') }}
                    </button>
                  </div>
                  <pre>{{ snippet.installCommand }}</pre>
                </template>
              </div>
              <p v-else-if="snippetError" role="alert">{{ snippetError }}</p>
              <p v-if="copyMessage" class="ecc-mcp-card__detail" role="status">
                {{ copyMessage }}
              </p>
            </TabPanel>
          </TabPanels>
        </Tabs>
      </div>
    </Dialog>
  </section>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { useEcosupStore } from '@/stores/ecosupStore'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import Tab from 'primevue/tab'
import TabList from 'primevue/tablist'
import TabPanel from 'primevue/tabpanel'
import TabPanels from 'primevue/tabpanels'
import Tabs from 'primevue/tabs'
import {
  buildEccMcpClientSnippet,
  type DesktopEccMcpAvailability,
  type DesktopEccMcpClientId,
  type DesktopEccMcpPolicy,
  type DesktopEccMcpStatus,
} from '@ecos-studio/shared'
import { fetchEccMcpStatus } from '@/api/eccMcp'
import { getOptionalDesktopApi } from '@/platform/desktop'

import AgentSetup from './AgentSetup.vue'
import { useI18n } from '@/i18n'

const emit = defineEmits<{ resources: [] }>()
const { t } = useI18n()
const availabilityLabels = computed<Record<DesktopEccMcpAvailability, string>>(() => ({
  ready: 'Ready',
  unsupported_cli: 'Unsupported contract',
  missing_cli: t('agentCliMissing'),
  prerequisites_missing: t('agentMissing'),
  error: 'Check failed',
}))

const clients: { id: DesktopEccMcpClientId; label: string }[] = [
  { id: 'claude-code', label: 'Claude Code' },
  { id: 'codex', label: 'Codex' },
  { id: 'cursor', label: 'Cursor' },
]
const status = ref<DesktopEccMcpStatus | null>(null)
const detailText = computed(() => {
  const detail = status.value?.detail
  if (!detail) return null
  const prefix = 'Optional frontend tools not installed ('
  const suffix = '); backend RTL-to-GDS MCP and Copilot are ready.'
  const start = detail.indexOf(prefix)
  const end = start >= 0 ? detail.indexOf(suffix, start + prefix.length) : -1
  if (start >= 0 && end >= 0) {
    const tools = detail.slice(start + prefix.length, end)
    const localizedNote = ui(
      'Optional frontend tools not installed ({0}); backend RTL-to-GDS MCP and Copilot are ready.',
      tools,
    )
    return `${detail.slice(0, start)}${localizedNote}${detail.slice(end + suffix.length)}`
  }
  return detail
})
const checking = ref(false)
const checkFailed = ref(false)
const open = ref(false)
const policy = ref<DesktopEccMcpPolicy>('read-only')
const client = ref<DesktopEccMcpClientId>('claude-code')
const copyMessage = ref('')

const preview = computed(() => {
  if (
    status.value?.availability !== 'ready' ||
    !status.value.prerequisitesReady ||
    !status.value.launch
  )
    return null
  try {
    return {
      snippet: buildEccMcpClientSnippet({
        client: client.value,
        mode: 'local',
        policy: policy.value,
        command: status.value.launch.command,
        prefixArgs: status.value.launch.prefixArgs,
      }),
    }
  } catch (error) {
    return {
      error:
        error instanceof Error ? error.message : 'Could not generate the configuration.',
    }
  }
})
const snippet = computed(() => preview.value?.snippet)
const snippetError = computed(() => preview.value?.error)

watch([preview, open], () => {
  copyMessage.value = ''
})

let pendingRefresh = false

async function refreshStatus(): Promise<void> {
  if (checking.value) {
    pendingRefresh = true
    return
  }
  checking.value = true
  checkFailed.value = false
  try {
    do {
      pendingRefresh = false
      status.value = await fetchEccMcpStatus()
      if (!status.value?.prerequisitesReady) open.value = false
    } while (pendingRefresh)
  } catch {
    pendingRefresh = false
    status.value = null
    checkFailed.value = true
  } finally {
    checking.value = false
  }
}

defineProps<{ sharedPanel?: boolean }>()
const ecosup = useEcosupStore()
watch(
  () => ecosup.completion,
  () => {
    void refreshStatus()
  },
)
let unsubscribeResources: (() => void) | undefined

onMounted(() => {
  const api = getOptionalDesktopApi()
  unsubscribeResources = api?.resources?.onChanged?.(() => {
    void refreshStatus()
  })
  void refreshStatus()
})

onUnmounted(() => {
  unsubscribeResources?.()
  unsubscribeResources = undefined
})

defineExpose({ refreshStatus })

async function copy(text: string, kind: 'config' | 'command'): Promise<void> {
  const displayed = snippet.value
  let message: string
  try {
    await navigator.clipboard.writeText(text)
    message = kind === 'config' ? 'Configuration copied.' : 'Command copied.'
  } catch {
    message = 'Clipboard unavailable. Select the preview text to copy it manually.'
  }
  if (open.value && displayed === snippet.value) copyMessage.value = message
}
</script>

<style scoped>
.ecc-mcp-card {
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  padding: 14px 16px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-secondary);
  color: var(--text-primary);
}

.ecc-mcp-card__header,
.ecc-mcp-card__actions,
.ecc-mcp-config__preview-header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.5rem;
}

.ecc-mcp-card__header h2 {
  margin: 0;
  font-size: 0.875rem;
  font-weight: 600;
}

.ecc-mcp-card__badge {
  padding: 0.15rem 0.45rem;
  border: 1px solid var(--border-color);
  border-radius: 999px;
  color: var(--text-secondary);
  font-size: 0.6875rem;
}

.ecc-mcp-card__badge[data-availability='ready'] {
  border-color: var(--accent-color);
  color: var(--text-primary);
}

.ecc-mcp-card__command,
.ecc-mcp-card__detail {
  display: block;
  margin: 0.375rem 0 0;
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  font-size: 0.75rem;
}

.ecc-mcp-card__actions {
  margin-top: 0.75rem;
}

.ecc-mcp-card button,
.ecc-mcp-config__preview button {
  min-height: 2.125rem;
  padding: 0.4rem 0.85rem;
  border: 1px solid var(--border-color);
  border-radius: 0.5rem;
  background: var(--bg-primary);
  color: var(--text-primary);
  font-size: 0.75rem;
}

.ecc-mcp-card button:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.ecc-mcp-card .ecc-mcp-card__primary {
  border-color: color-mix(in srgb, var(--accent-color) 45%, var(--border-color));
  background: color-mix(in srgb, var(--accent-color) 12%, var(--bg-primary));
}

.ecc-mcp-config {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 0.75rem;
}

.ecc-mcp-config__field {
  display: grid;
  gap: 0.25rem;
}

.ecc-mcp-config__field input,
.ecc-mcp-config__field select,
.ecc-mcp-config__preview pre {
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--border-color);
  border-radius: 0.5rem;
  background: var(--bg-secondary);
  color: var(--text-primary);
}

.ecc-mcp-config__preview-header {
  justify-content: space-between;
}

.ecc-mcp-config__preview pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 16rem;
  margin: 0.375rem 0 0.75rem;
  overflow: auto;
  font-size: 0.75rem;
  user-select: text;
}
</style>
