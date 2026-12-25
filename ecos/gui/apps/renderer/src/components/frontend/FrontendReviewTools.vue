<template>
  <div class="tools">
    <div v-for="tool in tools" :key="tool.id" class="tool">
      <i :class="tool.icon" aria-hidden="true"></i>
      <div>
        <strong>{{ tool.name }}</strong>
        <small :title="checks[tool.id]?.path || warnings[tool.id]">
          {{ displayPath(checks[tool.id]?.path) || ui(tool.hint) }}
        </small>
      </div>
      <span v-if="checks[tool.id]?.status === 'pass'" class="ready">
        <i class="ri-check-line" aria-hidden="true"></i> {{ ui('Ready') }}
      </span>
      <button
        v-else-if="tool.local || warnings[tool.id]"
        type="button"
        :disabled="disabled || busy"
        :aria-label="ui(tool.local ? 'Import {0}' : 'Install {0}', tool.name)"
        @click="manage(tool)"
      >
        {{
          active === tool.id ? ui('Working…') : tool.local ? ui('Import') : ui('Install')
        }}
      </button>
      <span v-else>{{ ui('Not checked') }}</span>
    </div>
    <p role="status" v-if="active">{{ progress }}</p>
    <p role="alert" v-else-if="failure">{{ failure }}</p>
    <p role="status" v-else-if="message">{{ message }}</p>
    <p v-else>
      {{
        ui(
          'Install uses Resource Manager, including required dependencies. Import links a trusted local folder containing the named executable.',
        )
      }}
    </p>
    <button type="button" :disabled="busy || disabled" @click="refresh">
      <i class="ri-refresh-line" aria-hidden="true"></i> {{ ui('Recheck tools') }}
    </button>
  </div>
</template>

<script setup lang="ts">
import { ui } from '@/i18n/messages'
import { onBeforeUnmount, ref } from 'vue'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{
  checks: Record<string, { status: string; path?: string }>
  warnings: Record<string, string>
  disabled: boolean
  recheck: () => Promise<void>
}>()
const busy = defineModel<boolean>('busy', { required: true })
const tools = [
  {
    id: 'yosys',
    name: 'Yosys',
    hint: 'OSS CAD Suite, including ABC and EQY',
    icon: 'ri-node-tree',
    local: false,
  },
  {
    id: 'clockcross',
    name: 'ClockCross',
    hint: 'Clock and reset crossings · Uses Yosys',
    icon: 'ri-shuffle-line',
    local: false,
  },
  {
    id: 'rtl-buddy-cdc',
    name: 'rtl-buddy-cdc',
    hint: 'Additional CDC checks · Uses Yosys',
    icon: 'ri-git-branch-line',
    local: false,
  },
  {
    id: 'eqy',
    name: 'EQY',
    hint: 'Included with Yosys · Local bin/eqy',
    icon: 'ri-scales-line',
    local: true,
  },
  {
    id: 'sta',
    name: 'OpenSTA',
    hint: 'Timing and power · Local bin/sta',
    icon: 'ri-timer-line',
    local: true,
  },
] as const
const active = ref('')
const failure = ref('')
const message = ref('')
const progress = ref('')
let unsubscribe: (() => void) | undefined
let disposed = false
onBeforeUnmount(() => {
  disposed = true
  unsubscribe?.()
  unsubscribe = undefined
})

function displayPath(path?: string) {
  if (!path) return ''
  const parts = path.split(/[\\/]/)
  return parts.length > 4 ? '…/' + parts.slice(-3).join('/') : path
}

async function refresh() {
  busy.value = true
  failure.value = message.value = ''
  try {
    await props.recheck()
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  } finally {
    busy.value = false
  }
}

async function manage(tool: (typeof tools)[number]) {
  if (busy.value || props.disabled) return
  const api = getDesktopApi()
  const resourceId = 'tool:' + tool.id
  busy.value = true
  active.value = tool.id
  failure.value = message.value = ''
  progress.value = tool.local ? 'Select a local installation.' : 'Resolving dependencies…'
  try {
    if (tool.local) {
      const path = await api.dialog.pickDirectory({
        title: ui('Select {0} folder containing bin/{1}', tool.name, tool.id),
      })
      if (!path || disposed) return
      await api.resources.importLocalPath({ resourceId, path })
    } else {
      unsubscribe = api.resources.onProgress((job) => {
        if (job.resource_id === resourceId || job.resource_id === 'tool:yosys')
          progress.value = job.message || job.phase
      })
      await api.resources.install({ resourceId })
    }
    if (disposed) return
    progress.value = 'Checking the ECC-FE runtime…'
    await props.recheck()
    const check = props.checks[tool.id]
    if (!check)
      message.value =
        'Registered. ECC-FE checks this tool when the corresponding analysis is enabled in saved settings.'
    else if (check.status !== 'pass')
      failure.value = ui(
        '{0} is still unavailable. {1}',
        tool.name,
        props.warnings[tool.id] || ui('Check the selected tool and environment.'),
      )
  } catch (error) {
    failure.value = error instanceof Error ? error.message : String(error)
  } finally {
    unsubscribe?.()
    unsubscribe = undefined
    active.value = ''
    busy.value = false
  }
}
</script>

<style scoped>
.tools {
  min-width: 0;
  font-size: 12px;
  color: var(--text-secondary);
}
.tool,
button,
.ready {
  display: flex;
  align-items: center;
  gap: 8px;
}
.tool {
  padding: 13px 0;
  border-bottom: 1px solid var(--border-color);
}
.tool > i {
  font-size: 18px;
  margin-right: 4px;
}
.tool > div {
  min-width: 0;
  flex: 1;
}
strong {
  font-size: 13px;
  color: var(--text-primary);
  font-weight: 600;
}
small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  font-size: 11.5px;
  margin-top: 3px;
}
.ready {
  color: var(--success-color);
  gap: 4px;
}
button {
  cursor: pointer;
  font-weight: 550;
  color: var(--accent-ink);
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 6px 10px;
}
button:hover:enabled {
  background: var(--bg-secondary);
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
p {
  margin: 10px 0;
  line-height: 1.5;
  overflow-wrap: anywhere;
  user-select: text;
}
[role='alert'] {
  color: var(--warn-color);
}
</style>
