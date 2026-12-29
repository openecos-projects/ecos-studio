<script setup lang="ts">
import type { DesktopEccMcpStatus } from '@ecos-studio/shared'
import { useI18n } from '@/i18n'
import { usePluginStore } from '@/stores/pluginStore'
import { useEcosupStore } from '@/stores/ecosupStore'
import EcosupProgress from './EcosupProgress.vue'

defineProps<{
  status: DesktopEccMcpStatus
  checking?: boolean
  compact?: boolean
  hideResult?: boolean
}>()
const emit = defineEmits<{ resources: [] }>()
const { t } = useI18n()
const ecosup = useEcosupStore()

async function install() {
  if (ecosup.busy) return
  const plugins = usePluginStore()
  if (
    await ecosup.install({
      withAgent: true,
      ...(ecosup.migration && { preservePdk: true }),
    })
  ) {
    await plugins.fetchTools({ silent: true })
  } else if (
    (!ecosup.available && !ecosup.lastResult) ||
    /ecosup (?:is )?unavailable/i.test(ecosup.lastResult?.message ?? '')
  ) {
    emit('resources')
  }
}
</script>

<template>
  <div
    v-if="
      status.availability === 'missing_cli' ||
      status.availability === 'prerequisites_missing'
    "
    class="agent-setup"
  >
    <span v-if="compact">{{ t('agentMissing') }}</span>
    <span
      v-for="id in status.missingPrerequisites"
      :key="id"
      class="component"
      :title="id"
    >
      {{ id === 'pdk:ics55' ? 'ICS55 9T PDK' : id }}
    </span>
    <button
      v-if="!ecosup.unsupportedPlatform"
      type="button"
      class="install"
      :disabled="ecosup.busy || checking || ecosup.mode === 'detecting'"
      @click="install"
    >
      {{
        ecosup.activeTask?.operation === 'install'
          ? t('agentInstalling')
          : t('agentInstall')
      }}
    </button>
    <EcosupProgress compact :hide-result="hideResult" />
  </div>
</template>

<style scoped>
.agent-setup {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.4rem;
  margin-block: 0.5rem;
  font-size: 0.75rem;
  overflow-wrap: anywhere;
}
.component {
  padding: 0.125rem 0.4rem;
  border: 1px solid var(--border-color);
  border-radius: 1rem;
}
.agent-setup .install {
  padding: 0.45rem 0.7rem;
  border: 1px solid var(--accent-color);
  border-radius: 0.4rem;
  background: color-mix(in srgb, var(--accent-color) 20%, var(--bg-primary));
  color: var(--text-primary);
  cursor: pointer;
}
.install:disabled {
  opacity: 0.65;
  cursor: wait;
}
</style>
