<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { storeToRefs } from 'pinia'
import { useEcosupStore } from '@/stores/ecosupStore'
import { useI18n } from '@/i18n'
import { formatBytes } from '@/utils/formatBytes'
import EcosupProgress from './EcosupProgress.vue'

defineProps<{ compact?: boolean; importingPdk?: boolean }>()
const emit = defineEmits<{ refresh: []; open: []; importPdk: [] }>()
const { t } = useI18n()
const store = useEcosupStore()
const {
  state,
  busy,
  mode,
  choices,
  installed,
  preview,
  migration,
  discovery,
  updateInfo,
} = storeToRefs(store)
const panel = ref<HTMLElement>()
const tiers = [
  ['lite', 126, 'ecosLite'],
  ['standard', 195, 'ecosStandard'],
  ['full', 578, 'ecosFull'],
] as const
const options = [
  ['withAgent', 'ecosAgent'],
  ['withCpuSim', 'ecosCpu'],
] as const
const preserved = computed(() => {
  const hint = migration.value
  if (!hint) return ''
  return [
    hint.ownership !== 'managed' &&
      t(hint.ownership === 'imported' ? 'ecosImported' : 'ecosShared'),
    hint.externalPdkRoot,
    hint.eccOnly && t('ecosOnly'),
    hint.tier,
    hint.ccs.length && 'CCS',
    hint.withAgent && t('ecosAgent'),
    hint.withCpuSim && t('ecosCpu'),
  ]
    .filter(Boolean)
    .join(' · ')
})
watch(
  () => store.completion,
  () => emit('refresh'),
)
function focus() {
  panel.value?.scrollIntoView({ block: 'start' })
  panel.value?.focus({ preventScroll: true })
}
defineExpose({ refresh: store.refresh, focus })
</script>
<template>
  <span v-if="mode === 'detecting'" role="status" class="muted">{{
    t('ecosDetecting')
  }}</span>
  <section v-else-if="store.unsupportedPlatform" role="status" class="ecos-panel">
    {{ t('ecosLinuxRequired') }}
  </section>
  <slot v-else-if="!store.available || mode === 'legacy' || mode === 'unavailable'" />
  <button v-else-if="compact" class="ecos-link" type="button" @click="emit('open')">
    ICS55 9T · {{ state.tier || t('ecosChoose') }} →
  </button>
  <section v-else ref="panel" class="ecos-panel" aria-label="ecosup" tabindex="-1">
    <div class="row heading">
      <strong>{{ t('ecosCore') }}</strong>
      <button class="link" :disabled="busy" @click="store.checkUpdates()">
        {{ t('ecosCheck') }}
      </button>
    </div>
    <div v-if="migration" class="notice">
      {{
        t('ecosMigration', {
          profile: [migration.previousProfile, migration.previousVersion]
            .filter(Boolean)
            .join(' · '),
        })
      }}
      <div v-if="preserved">{{ t('ecosKeep', { options: preserved }) }}</div>
      <button :disabled="busy" @click="store.reviewMigration()">
        {{ t('ecosUpgrade') }}
      </button>
    </div>
    <div v-if="discovery?.kind === 'cli_incompatible'" class="notice">
      {{ t('ecosCliMismatch', { version: discovery.cliVersion || '' }) }}
    </div>
    <div v-if="updateInfo?.status === 'channel_older'" class="notice">
      {{
        t('ecosOlderChannel', {
          version: updateInfo.latestTag || updateInfo.latestVersion || '',
        })
      }}
    </div>
    <div
      v-else-if="
        updateInfo?.status === 'incompatible_available' ||
        updateInfo?.status === 'update_available'
      "
      class="notice"
    >
      {{
        t(
          updateInfo.status === 'incompatible_available'
            ? 'ecosStudioUpdate'
            : 'ecosUpdate',
          { version: updateInfo.latestTag || updateInfo.latestVersion || '' },
        )
      }}
    </div>
    <div>ICS55 9T · {{ t('ecosPdkSize') }}</div>
    <div class="tiers">
      <button
        v-for="[tier, size, detail] in tiers"
        :key="tier"
        :disabled="busy"
        :aria-pressed="choices.tier === tier"
        @click="store.choose({ tier })"
      >
        <span class="tier-name"
          ><strong>{{ tier }}</strong>
          <small v-if="tier === 'standard'">{{ t('ecosRecommended') }}</small></span
        >
        <span>~{{ size }} MB</span>
        <span class="muted">{{ t(detail) }}</span>
      </button>
    </div>
    <label v-for="[key, label] in options" :key="key" class="row">
      <input
        type="checkbox"
        :checked="choices[key]"
        :disabled="busy || installed?.[key]"
        @change="store.choose({ [key]: !choices[key] })"
      />
      {{ t(label) }} <small v-if="installed?.[key]">{{ t('ecosIncluded') }}</small>
    </label>
    <div v-if="preview" class="notice">
      {{
        t('ecosPlan', {
          download: formatBytes(preview.downloadBytes),
          reuse: formatBytes(preview.reusedBytes),
          peak: formatBytes(preview.requiredDiskBytes),
          free: formatBytes(preview.availableDiskBytes),
        })
      }}
      <strong v-if="!preview.diskOk">{{ t('ecosDisk') }}</strong>
    </div>
    <div class="row">
      <button
        class="primary"
        :disabled="busy"
        @click="store.readyToInstall ? store.install() : store.resolve()"
      >
        {{ store.readyToInstall ? t('install') : t('ecosPreview') }}
      </button>
      <button
        class="import-pdk"
        :disabled="busy || importingPdk"
        @click="emit('importPdk')"
      >
        {{ t('importPdk') }}
      </button>
      <template v-if="state.snapshot">
        <button
          v-if="state.tier !== 'full'"
          :disabled="busy"
          @click="store.add('extra', 'pdk')"
        >
          {{ t('ecosExtra') }}
        </button>
        <button
          v-if="!state.ccs && !installed?.ccs.length"
          :disabled="busy"
          @click="store.add('ccs', 'pdk')"
        >
          + CCS
        </button>
        <small v-else>CCS · {{ t('ecosIncluded') }}</small>
        <button :disabled="busy" @click="store.doctor()">{{ t('ecosVerify') }}</button>
      </template>
      <button
        v-if="state.missing"
        :disabled="busy"
        @click="store.add(state.missing, 'pdk')"
      >
        {{ t('ecosMissing') }} {{ state.missing }}
      </button>
    </div>
    <EcosupProgress />
    <div class="muted">
      {{
        [state.profile || 'Studio', state.tier, state.dataRoot]
          .filter(Boolean)
          .join(' · ')
      }}
    </div>
  </section>
</template>
<style scoped>
.ecos-panel {
  container-type: inline-size;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  box-sizing: border-box;
  padding: 14px 16px;
  border: 1px solid var(--border-color);
  border-radius: 10px;
  background: var(--bg-secondary);
  font-size: 12.5px;
  overflow-wrap: anywhere;
  scroll-margin: 14px;
}
.row {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.heading {
  justify-content: space-between;
  font-size: 14px;
}
.tiers {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(116px, 100%), 1fr));
  gap: 6px;
}
.tiers button {
  text-align: left;
  line-height: 1.5;
  padding: 8px;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
}
.tier-name small {
  margin-inline-start: 4px;
}
@container (max-width:480px) {
  .tier-name {
    min-height: 3em;
  }
  .tier-name small {
    display: block;
    margin: 0;
  }
}
.muted {
  color: var(--text-secondary);
  font-size: 12px;
}
button {
  border-radius: 6px;
  border: 1px solid var(--border-color);
  padding: 5px 10px;
  color: inherit;
  background: var(--bg-primary);
  cursor: pointer;
}
button[aria-pressed='true'],
button.primary {
  border-color: var(--accent-color);
  background: var(--accent-soft);
}
button.link {
  background: transparent;
  border: none;
  font-size: 12px;
}
button.link,
small {
  color: var(--accent-color);
}
input {
  accent-color: var(--accent-color);
}
button:disabled {
  opacity: 0.55;
  cursor: default;
}
.notice {
  background: var(--bg-primary);
  padding: 8px 10px;
  line-height: 1.5;
  border-inline-start: 3px solid var(--accent-color);
  border-radius: 4px;
  font-variant-numeric: tabular-nums;
}
.notice button,
.notice strong {
  display: block;
  margin-top: 5px;
}
</style>
