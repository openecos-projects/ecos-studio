<template>
  <div class="picker">
    <div class="bar">
      <h3>{{ t('frontendLibraryTitle') }}</h3>
      <button type="button" @click="emit('back')">
        <i class="ri-arrow-left-line" aria-hidden="true"></i>{{ t('back') }}
      </button>
    </div>
    <label v-if="platform">
      {{ t('frontendLibraryPdk') }}
      <select
        :value="platform.id"
        :title="platform.root"
        :disabled="disabled"
        @change="scan(($event.target as HTMLSelectElement).value)"
      >
        <option
          v-for="item in platforms"
          :key="item.id"
          :value="item.id"
          :title="item.root"
        >
          {{ platformLabel(item) }}
        </option>
      </select>
    </label>
    <p v-if="loading" role="status">{{ t('frontendLibraryLoading') }}</p>
    <div v-else-if="!choice" class="empty">
      <p role="status">
        {{
          failure
            ? t('pdkScanFailed')
            : t(platform ? 'frontendLibraryUnknown' : 'frontendLibraryEmpty')
        }}
      </p>
      <p v-if="failure" role="alert">{{ failure }}</p>
      <p>{{ t('frontendLibraryManual') }}</p>
      <button type="button" :disabled="disabled" @click="load">{{ t('retry') }}</button>
    </div>
    <template v-else>
      <div v-if="recommended" class="recommend">
        <div>
          <strong>{{ t('frontendLibraryEstimate') }}</strong
          ><br />{{ describeLibrary(recommended) }}
        </div>
        <button
          type="button"
          :title="recommended.path"
          :disabled="disabled"
          @click="emit('select', recommended.path)"
        >
          {{ t('frontendLibraryRecommend') }}
        </button>
      </div>
      <div class="filters">
        <label v-for="key in dimensions" :key="key">
          {{ t(labels[key]) }}
          <select
            :name="key"
            :value="choice[key]"
            :disabled="disabled"
            @change="change(key, ($event.target as HTMLSelectElement).value)"
          >
            <option v-for="value in options(key)" :key="value" :value="value">
              {{ optionLabel(value) }}
            </option>
          </select>
        </label>
      </div>
      <label v-if="matches.length > 1">
        {{ t('frontendLibraryFile') }}
        <select v-model="choice" :disabled="disabled" :title="choice.path">
          <option v-for="row in matches" :key="row.path" :value="row">
            {{ row.path }}
          </option>
        </select>
      </label>
      <div class="bar result">
        <code :title="choice.path">{{ choice.file }}</code>
        <button
          class="apply"
          type="button"
          :disabled="disabled"
          @click="emit('select', choice.path)"
        >
          {{ t('frontendLibraryApply') }}
        </button>
      </div>
    </template>
  </div>
</template>
<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import { normalizeLocalPath, type PdkInstallationSnapshot } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useI18n, type MessageKey } from '@/i18n'
import {
  dimensions,
  describeLibrary,
  filterChoices,
  libraryChoices,
  orderedInstallations,
  recommendedLibrary,
  type Dimension,
  type Library,
} from './reviewLibraries'

const props = defineProps<{ current: string; disabled: boolean }>()
const emit = defineEmits<{ select: [path: string]; back: [] }>()
const { t } = useI18n()
const platforms = ref<PdkInstallationSnapshot[]>([])
const platform = ref<PdkInstallationSnapshot>()
const loading = ref(true)
const failure = ref('')
const rows = ref<Library[]>([])
const choice = ref<Library>()
const recommended = computed(() =>
  platform.value?.readiness === 'ready' ? recommendedLibrary(rows.value) : undefined,
)
const matches = computed(() =>
  rows.value.filter((row) => dimensions.every((key) => row[key] === choice.value?.[key])),
)
const labels = {
  cell: 'frontendLibraryCell',
  corner: 'frontendLibraryCorner',
  voltage: 'frontendLibraryVoltage',
  temperature: 'frontendLibraryTemperature',
} as const
const terms: Record<string, MessageKey> = {
  SVT: 'frontendLibraryStandard',
  LVT: 'frontendLibraryLow',
  HVT: 'frontendLibraryHigh',
  TT: 'frontendLibraryTypical',
  SS: 'frontendLibrarySlow',
  FF: 'frontendLibraryFast',
}

function optionLabel(value: string) {
  return terms[value] ? value + ' · ' + t(terms[value]) : value
}
function platformLabel(item: PdkInstallationSnapshot) {
  const name = item.familyId === 'ics55' ? 'ICS55' : item.displayName
  const duplicate = platforms.value.some(
    (other) =>
      other.id !== item.id &&
      other.familyId === item.familyId &&
      other.version === item.version &&
      other.ownership === item.ownership,
  )
  return [
    name,
    item.version?.replace(/^ics55-/i, ''),
    item.ownership === 'imported' ? t('frontendLibraryImported') : null,
    duplicate ? item.root : null,
  ]
    .filter(Boolean)
    .join(' ')
}
function options(key: Dimension) {
  const values = [
    ...new Set(filterChoices(rows.value, choice.value!, key).map((row) => row[key])),
  ]
  if (key === 'temperature' || key === 'voltage')
    values.sort((a, b) => parseFloat(a) - parseFloat(b))
  return values
}
function change(key: Dimension, value: string) {
  const previous = choice.value!
  let available = filterChoices(rows.value, previous, key).filter(
    (row) => row[key] === value,
  )
  for (const next of dimensions.slice(dimensions.indexOf(key) + 1)) {
    const same = available.filter((row) => row[next] === previous[next])
    if (same.length) available = same
  }
  choice.value = available[0]
}

let generation = 0
async function scan(id: string) {
  const item = platforms.value.find((p) => p.id === id)
  if (!item) return
  const request = ++generation
  platform.value = item
  rows.value = []
  choice.value = undefined
  failure.value = ''
  loading.value = true
  try {
    const result = await getDesktopApi().workspace.scanPdkDirectory(item.root)
    if (request !== generation) return
    rows.value = libraryChoices(result.canonicalPath, result.detectedFiles.files)
    const current = normalizeLocalPath(props.current)
    const saved = rows.value.filter(
      (row) => row.path === current || 'pdk:' + row.file === props.current,
    )
    choice.value = saved.length === 1 ? saved[0] : (recommended.value ?? rows.value[0])
  } catch (e) {
    if (request === generation) failure.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (request === generation) loading.value = false
  }
}
async function load() {
  loading.value = true
  failure.value = ''
  const selected = platform.value?.id
  platform.value = undefined
  try {
    platforms.value = orderedInstallations(
      await getDesktopApi().pdkInventory.list(),
      props.current,
    )
    const item = platforms.value.find((p) => p.id === selected) ?? platforms.value[0]
    if (item) return scan(item.id)
  } catch (e) {
    failure.value = e instanceof Error ? e.message : String(e)
  }
  loading.value = false
}
onMounted(load)
</script>
<style scoped>
.picker {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 16px;
  font-size: 13px;
  color: var(--text-primary);
  min-height: 390px;
  align-content: start;
}
.bar,
.recommend {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h3,
p {
  margin: 0;
}
h3 {
  font-size: 14px;
}
label {
  display: grid;
  gap: 6px;
  min-width: 0;
  font-size: 12px;
  font-weight: 550;
}
.filters {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}
select,
button {
  font: inherit;
  border: 1px solid var(--border-color);
  border-radius: 6px;
  cursor: pointer;
}
select {
  height: 34px;
  padding: 0 8px;
  min-width: 0;
  width: 100%;
  color: var(--text-primary);
  background: var(--bg-primary);
  font-size: 13px;
  font-weight: 400;
}
button {
  display: flex;
  align-items: center;
  gap: 5px;
  white-space: nowrap;
  background: var(--bg-primary);
  color: var(--accent-ink);
  font-size: 12px;
  font-weight: 550;
  padding: 7px 10px;
}
button:hover:enabled {
  background: var(--bg-secondary);
}
:focus-visible {
  outline: 2px solid var(--accent-ink);
  outline-offset: 2px;
}
:disabled {
  opacity: 0.55;
  cursor: default;
}
.recommend {
  padding: 11px 12px;
  background: var(--accent-soft);
  border-radius: 7px;
  font-size: 12px;
  line-height: 1.6;
}
strong {
  color: var(--accent-ink);
}
.result {
  border-top: 1px solid var(--border-color);
  padding-top: 14px;
}
code {
  font-family: inherit;
  text-wrap: balance;
}
code,
.empty,
p {
  overflow-wrap: anywhere;
  color: var(--text-secondary);
  line-height: 1.5;
  font-size: 12px;
}
.empty p {
  margin-bottom: 10px;
}
[role='alert'] {
  color: var(--warn-color);
}
.apply {
  color: var(--accent-text);
  background: var(--accent-action);
  border-color: transparent;
}
.apply:hover:enabled {
  background: var(--accent-action-hover);
}
</style>
