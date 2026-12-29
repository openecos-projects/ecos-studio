<template>
  <details class="setup-suites" open>
    <summary>{{ t('quickSetupSuites') }}</summary>
    <div v-if="ecosup.mode === 'ecosup'" class="suite-grid">
      <section v-for="suite in ecosupSuites" :key="suite.id" class="suite managed">
        <h2>{{ t(suite.title) }}</h2>
        <p>{{ t(suite.purpose) }}</p>
        <button type="button" :disabled="ecosup.busy" @click="emit('review', suite.id)">
          {{ t('ecosReview') }}
        </button>
      </section>
    </div>
    <div v-else-if="ecosup.mode !== 'detecting'" class="suite-grid">
      <section v-for="suite in suites" :key="suite.id" class="suite">
        <div class="suite-heading">
          <h2>{{ suite.title }}</h2>
          <span v-if="suite.members.length" class="suite-count">
            {{
              suite.missingCount === 0
                ? t('ready')
                : t('suiteInstalled', {
                    installed:
                      suite.members.length + suite.unresolved.length - suite.missingCount,
                    total: suite.members.length + suite.unresolved.length,
                  })
            }}
          </span>
        </div>
        <p>{{ suite.purpose }}</p>
        <p v-for="requirement in suite.unresolved" :key="requirement">
          {{ t('suiteMissingPdk', { name: requirement.slice('pdk:'.length) }) }}
        </p>
        <div class="suite-footer">
          <span v-if="suite.members.length">
            {{ t('suiteMissing', { count: suite.missingCount, size: suite.size }) }}
          </span>
          <span v-else>{{ t('suiteUnavailable') }}</span>
          <button
            type="button"
            :disabled="suite.busy || !suite.installable.length"
            @click="install(suite)"
          >
            {{ t('suiteInstall', { count: suite.installable.length }) }}
          </button>
        </div>
        <p v-if="active[suite.id]" aria-live="polite">
          {{ t('suiteProgress', { name: active[suite.id] }) }}
        </p>
      </section>
    </div>
  </details>
</template>

<script setup lang="ts">
import { computed, reactive } from 'vue'
import { useI18n } from '@/i18n'
import { usePluginStore } from '@/stores/pluginStore'
import { useEcosupStore } from '@/stores/ecosupStore'
import type { EcosupSuite } from '@ecos-studio/shared'
import { buildSetupSuites, ecosupSuites } from '@/views/pluginSetupSuites'
import {
  formatResourceSizeMb,
  primaryActionForRow,
  type ResourceRow,
} from '@/views/pluginToolsRows'

const ecosup = useEcosupStore()
const emit = defineEmits<{ review: [suite: EcosupSuite] }>()
const props = defineProps<{ rows: ResourceRow[] }>()
const { t } = useI18n()
const store = usePluginStore()
const active = reactive({ backend: '', frontend: '' })
type SuiteId = keyof typeof active

const suites = computed(() => {
  const groups = buildSetupSuites(props.rows)
  return (['backend', 'frontend'] as const).map((id) => {
    const { missing, unresolved, ...suite } = groups[id]
    const knownSize = missing.reduce((total, row) => total + row.sizeMb, 0)
    const size = formatResourceSizeMb(knownSize)
    const hasUnknownSize =
      unresolved.length > 0 ||
      missing.some((row) => !row.sizeMb || row.resource.size_partial)
    return {
      id,
      title: t(id === 'backend' ? 'backendSuite' : 'frontendSuite'),
      purpose: t(id === 'backend' ? 'backendSuitePurpose' : 'frontendSuitePurpose'),
      ...suite,
      unresolved,
      busy: Boolean(active[id]) || missing.some((row) => row.statusKind === 'installing'),
      size: hasUnknownSize
        ? knownSize
          ? t('suitePartialSize', { size })
          : t('suiteUnknownSize')
        : size,
    }
  })
})

async function install(suite: {
  id: SuiteId
  installable: ResourceRow[]
  busy: boolean
}) {
  if (suite.busy || active[suite.id]) return
  try {
    for (const planned of suite.installable) {
      const row = suites.value
        .find(({ id }) => id === suite.id)
        ?.installable.find(({ id }) => id === planned.id)
      if (!row) continue
      active[suite.id] = row.name
      if (primaryActionForRow(row) === 'update') {
        await store.updateResource(row.resource.id)
      } else {
        await store.installResource(row.resource.id)
      }
    }
  } finally {
    active[suite.id] = ''
  }
}
</script>

<style scoped>
.setup-suites {
  flex: 0 0 auto;
  margin-bottom: 10px;
  color: var(--text-secondary);
  font-size: 12px;
}

.setup-suites summary {
  width: fit-content;
  padding: 3px 0;
  color: var(--text-primary);
  font-weight: 700;
  cursor: pointer;
}

.suite-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(230px, 100%), 1fr));
  gap: 8px;
  margin-top: 4px;
}

.suite {
  padding: 8px;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
}

.managed {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.managed button {
  margin-top: auto;
}
.suite h2 {
  margin: 0;
  color: var(--text-primary);
  font-size: 12px;
  font-weight: 700;
}

.suite-heading,
.suite-footer {
  display: flex;
  flex-wrap: wrap;
  justify-content: space-between;
  align-items: center;
  gap: 4px 8px;
}

.suite p {
  margin: 4px 0;
}

.suite-count,
.suite button {
  color: var(--accent-color);
}

.suite button {
  padding: 3px 7px;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
  font-weight: 600;
  cursor: pointer;
}

.suite button:disabled {
  opacity: 0.55;
  cursor: default;
}
</style>
