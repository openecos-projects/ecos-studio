<template>
  <div class="sdc-editor">
    <div class="bar">
      <h3>{{ t('frontendSdcTitle') }}</h3>
      <button type="button" @click="emit('back')">
        <i class="ri-arrow-left-line" aria-hidden="true"></i>{{ t('back') }}
      </button>
    </div>
    <p v-if="loading" role="status">{{ t('frontendSdcLoading') }}</p>
    <div v-else-if="!design || failure" class="notice">
      <p role="alert">{{ failure || t('frontendSdcMissing') }}</p>
      <p>{{ t('frontendSdcManual') }}</p>
      <button type="button" :disabled="disabled" @click="load">{{ t('retry') }}</button>
    </div>
    <template v-else>
      <div class="source" :title="design.top">
        <i class="ri-cpu-line" aria-hidden="true"></i>{{ design.top }}
        <span>{{ t(sourceLabels[design.source]) }}</span>
      </div>
      <div class="fields">
        <label
          >{{ t('frontendSdcPort') }}
          <select name="clock" v-model="clock" :disabled="disabled">
            <option value="" disabled>{{ t('frontendSdcSelect') }}</option>
            <option v-for="name in clocks" :key="name" :value="name">{{ name }}</option>
          </select>
        </label>
        <label
          >{{ t('frontendSdcFrequency') }} (MHz)
          <input
            name="frequency"
            v-model.trim="frequency"
            inputmode="decimal"
            :disabled="disabled"
          />
        </label>
        <label
          >{{ t('frontendSdcInput') }} (ns)
          <input
            name="inputDelay"
            v-model.trim="inputDelay"
            inputmode="decimal"
            :disabled="disabled || !inputs.length"
          />
        </label>
        <label
          >{{ t('frontendSdcOutput') }} (ns)
          <input
            name="outputDelay"
            v-model.trim="outputDelay"
            inputmode="decimal"
            :disabled="disabled"
          />
        </label>
      </div>
      <p v-if="design.source === 'rtl'">{{ t('frontendSdcConfirmClock') }}</p>
      <p v-if="!restored">{{ t('frontendSdcAssumption') }}</p>
      <div v-if="preview?.spec" class="preview">
        <div class="bar">
          <strong>{{ t('frontendSdcPeriod') }} {{ period }} ns</strong>
          <svg
            viewBox="0 0 124 20"
            width="124"
            height="20"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
          >
            <path d="M12 0V20M62 0V20M112 0V20" stroke-dasharray="2 2" opacity=".5" />
            <path d="M0 16H12V4H37V16H62V4H87V16H112V4H124" stroke-width="1.7" />
          </svg>
        </div>
        <pre tabindex="0" aria-label="SDC">{{ preview.text }}</pre>
      </div>
      <p v-else role="alert">{{ problem || preview?.error }}</p>
      <div class="bar">
        <p>{{ t('frontendSdcSave') }}</p>
        <button
          type="button"
          class="apply"
          :disabled="disabled || !preview?.spec"
          @click="preview?.spec && emit('select', preview.spec)"
        >
          {{ t('frontendSdcApply') }}
        </button>
      </div>
    </template>
  </div>
</template>
<script setup lang="ts">
import { computed, ref, onBeforeUnmount, watch } from 'vue'
import { frontendSdcText, joinLocalPath, type FrontendSdc } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { useI18n } from '@/i18n'
import { clockDesign, inputTargets, savedSdc, type ClockDesign } from './reviewSdc'

const props = defineProps<{
  root: string
  current: string
  draft?: FrontendSdc
  disabled: boolean
}>()
const emit = defineEmits<{ select: [spec: FrontendSdc]; back: [] }>()
const { t } = useI18n()
const sourceLabels = {
  rtl: 'frontendSdcRtl',
  netlist: 'frontendSdcNetlist',
  contract: 'frontendSdcContract',
} as const
const design = ref<ClockDesign | null>(null)
const loading = ref(true)
const failure = ref('')
const clock = ref('')
const frequency = ref('')
const inputDelay = ref('1')
const outputDelay = ref('1')
const restored = ref(false)
const clocks = computed(
  () =>
    design.value?.ports
      .filter((p) => p.direction === 'input' && p.width === 1)
      .map((p) => p.name) ?? [],
)
const inputs = computed(() =>
  design.value ? inputTargets(design.value, clock.value) : [],
)
const period = computed(() => Number((1000 / Number(frequency.value)).toFixed(9)))
const problem = computed(() => {
  if (!design.value) return ''
  if (!clocks.value.length) return t('frontendSdcUnsupported')
  if (design.value.candidates.length > 1) return t('frontendSdcMultiple')
  if (!clocks.value.includes(clock.value)) return t('frontendSdcSelect')
  if (
    !/^\d*\.?\d+$/.test(frequency.value) ||
    !Number.isFinite(period.value) ||
    period.value <= 0
  )
    return t('frontendSdcBadFrequency')
  if (
    ![inputDelay.value, outputDelay.value].every(
      (v) => /^-?\d*\.?\d+$/.test(v) && Number.isFinite(Number(v)),
    )
  )
    return t('frontendSdcBadDelay')
  if (design.value.ports.some((p) => p.direction === 'inout'))
    return t('frontendSdcUnsupported')
  return ''
})
const preview = computed(() => {
  if (problem.value || !design.value) return null
  const spec = {
    clock: clock.value,
    frequencyMHz: Number(frequency.value),
    inputDelayNs: Number(inputDelay.value),
    outputDelayNs: Number(outputDelay.value),
    inputs: inputs.value,
  }
  try {
    return { spec, text: frontendSdcText(spec) }
  } catch (e) {
    return { error: e instanceof Error ? e.message : String(e) }
  }
})

async function readDesign(root: string, token: number) {
  const api = getDesktopApi().workspace
  const params = JSON.parse(
    await api.readProjectTextFile(joinLocalPath(root, 'home/parameters.json')),
  )
  if (token !== request) return null
  if (params.frontend_design_kind === 'generic_rtl') {
    const inputs = await api.frontendInputs(true)
    if (token !== request) return null
    if (
      inputs &&
      (inputs.root !== root ||
        inputs.layout !== 'workspace' ||
        inputs.top !== params['Top module'])
    ) {
      throw new Error(t('frontendSdcChanged'))
    }
    // Only runtimes without port discovery fall back to the old Review report.
    if (inputs?.port_error) {
      throw new Error(t('frontendSdcDiscoveryError') + ' ' + inputs.port_error)
    }
    if (inputs?.ports !== undefined) {
      const info = clockDesign(params, null, { top: inputs.top, ports: inputs.ports })
      if (!info) throw new Error(t('frontendSdcRtlMissing'))
      return info
    }
  }
  const raw = await api.readOptionalProjectTextFile(
    joinLocalPath(root, 'review_fe/report/yosys_precheck_netlist.json'),
  )
  return clockDesign(params, raw ? JSON.parse(raw) : null)
}

let request = 0
async function load() {
  const token = ++request
  const root = props.root
  loading.value = true
  failure.value = ''
  design.value = null
  try {
    const info = await readDesign(root, token)
    if (token !== request || !info) return
    let existing = props.draft
    if (
      !existing &&
      props.current.startsWith(joinLocalPath(root, 'home/review-')) &&
      /review-[a-f0-9-]{36}\.sdc$/.test(props.current)
    ) {
      const text = await getDesktopApi().workspace.readOptionalProjectTextFile(
        props.current,
      )
      if (token !== request) return
      if (text) existing = savedSdc(text, info)
    }
    design.value = info
    clock.value = existing?.clock ?? info.clock
    frequency.value = String(existing?.frequencyMHz ?? info.frequencyMHz ?? '')
    inputDelay.value = String(existing?.inputDelayNs ?? 1)
    outputDelay.value = String(existing?.outputDelayNs ?? 1)
    restored.value = !!existing
  } catch (e) {
    if (token === request) failure.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (token === request) loading.value = false
  }
}
watch(() => props.root, load, { immediate: true })
onBeforeUnmount(() => {
  request++
})
</script>
<style scoped>
.sdc-editor {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  align-content: start;
  gap: 12px;
  min-height: 410px;
  font-size: 13px;
  color: var(--text-primary);
}
.bar,
.source {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
h3,
p,
pre {
  margin: 0;
}
h3 {
  font-size: 14px;
}
.source,
p {
  font-size: 12px;
  color: var(--text-secondary);
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.source {
  justify-content: flex-start;
  gap: 6px;
}
.source span {
  white-space: nowrap;
  margin-left: auto;
}
.fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
label {
  display: grid;
  gap: 5px;
  min-width: 0;
  font-size: 12px;
  font-weight: 550;
}
select,
input,
button {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  background: var(--bg-primary);
  color: var(--text-primary);
  font: inherit;
}
select,
input {
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  font-size: 13px;
  font-weight: 400;
}
button {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 550;
  white-space: nowrap;
  color: var(--accent-ink);
}
button,
select {
  cursor: pointer;
}
button:hover:enabled {
  background: var(--bg-secondary);
}
button.apply {
  background: var(--accent-action);
  color: var(--accent-text);
  border-color: transparent;
}
button.apply:hover:enabled {
  background: var(--accent-action-hover);
}
:disabled {
  opacity: 0.55;
  cursor: default;
}
:focus-visible {
  outline: 2px solid var(--accent-ink);
  outline-offset: 2px;
}
.preview {
  border-radius: 7px;
  border: 1px solid var(--border-color);
  overflow: hidden;
}
.preview .bar {
  padding: 6px 10px;
  font-size: 12px;
  background: var(--accent-soft);
  color: var(--accent-ink);
}
pre {
  font-size: 11.5px;
  line-height: 1.5;
  padding: 8px 10px;
  overflow: auto;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 108px;
  background: var(--bg-secondary);
}
[role='alert'] {
  color: var(--warn-color);
}
.notice p {
  margin-bottom: 10px;
}
</style>
