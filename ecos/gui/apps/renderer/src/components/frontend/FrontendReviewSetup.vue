<template>
  <Dialog
    visible
    modal
    :draggable="false"
    :closable="!saving && !toolBusy"
    :close-on-escape="!saving && !toolBusy"
    :aria-label="t('frontendReviewSetup')"
    :style="{ width: 'min(810px, calc(100vw - 48px))' }"
    :pt="{
      content: { style: 'padding:0' },
      header: { style: 'padding:16px 22px' },
      footer: { style: 'padding:0' },
    }"
    @update:visible="emit('close')"
  >
    <template #header>
      <div class="heading">
        <i aria-hidden="true" class="ri-equalizer-line"></i>
        {{ full ? ui('Run all 7 checks') : t('frontendReviewSetup') }}
        <code v-if="topModule">{{ topModule }}</code>
      </div>
    </template>
    <div v-if="!previous" class="loading" :role="error ? 'alert' : 'status'">
      {{ error || ui('Reading workspace settings and checking tools…') }}
      <button v-if="error" @click="load">{{ ui('Retry') }}</button>
    </div>
    <div v-else ref="layout" class="layout">
      <section class="inputs">
        <h3>{{ ui('Design inputs') }}</h3>
        <p v-if="full && !readOnly" class="preflight" role="status">
          <strong>{{
            persisted
              ? ui('Settings saved. Review has not started.')
              : ui('All seven checks selected')
          }}</strong>
          {{
            dirty
              ? ui(
                  'Save to validate files and check EQY, Make and OpenSTA before running.',
                )
              : ui('ECC-FE checks saved inputs and tools before running.')
          }}
        </p>
        <template v-for="file in files" :key="file.key">
          <div v-if="file.key !== 'review_power_vcd' || draft.review_power" class="field">
            <div class="field-head">
              <label :for="file.key">{{ ui(file.label) }}</label>
              <button
                v-if="file.key !== 'review_power_vcd' && !readOnly"
                :class="file.key === 'review_sdc' ? 'create-sdc' : 'from-pdk'"
                type="button"
                :aria-expanded="picker === file.key"
                :disabled="locked"
                @click="togglePicker(file.key)"
              >
                <i
                  :class="file.key === 'review_sdc' ? 'ri-pulse-line' : 'ri-stack-line'"
                  aria-hidden="true"
                ></i
                >{{
                  t(file.key === 'review_sdc' ? 'frontendSdcOpen' : 'frontendLibraryOpen')
                }}
              </button>
            </div>
            <div class="path" :class="{ selected: draft[file.key] }">
              <span v-if="draft[file.key]" aria-hidden="true">{{
                draft[file.key].split(/[\\/]/).pop()
              }}</span>
              <input
                :id="file.key"
                v-model.trim="draft[file.key]"
                :title="draft[file.key]"
                :placeholder="ui(file.placeholder)"
                @input="manualFile(file.key)"
                :disabled="locked"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <button
                v-if="draft[file.key]"
                :aria-label="ui('Clear {0}', ui(file.label))"
                :disabled="locked"
                @click="setFile(file.key, '')"
              >
                <i aria-hidden="true" class="ri-close-line"></i>
              </button>
              <button
                :aria-label="ui('Choose {0}', ui(file.label))"
                :disabled="locked"
                @click="pick(file)"
              >
                <i aria-hidden="true" class="ri-folder-open-line"></i>
              </button>
            </div>
            <small
              v-if="
                full && !readOnly && !draft[file.key] && file.key !== 'review_power_vcd'
              "
              role="alert"
              >Required · {{ ui(file.hint) }}</small
            >
            <small
              v-else-if="draft[file.key] === previous[file.key] && warnings[file.check]"
              role="alert"
              :title="warnings[file.check]"
              >{{ warnings[file.check] }}</small
            >
            <small v-else-if="file.key === 'review_sdc' && generatedSdc">{{
              t('frontendSdcDraft', {
                clock: generatedSdc.clock,
                frequency: generatedSdc.frequencyMHz,
              })
            }}</small>
            <small v-else-if="file.key === 'review_liberty' && librarySummary">{{
              librarySummary
            }}</small>
            <small v-else>{{ ui(file.hint) }}</small>
          </div>
        </template>
        <div v-if="draft.review_power" class="field">
          <label for="review_power_scope">{{ ui('VCD scope') }}</label>
          <div class="path">
            <input
              id="review_power_scope"
              v-model.trim="draft.review_power_scope"
              :disabled="locked"
              :placeholder="ui('tb/dut')"
            />
          </div>
        </div>
        <svg
          v-else
          viewBox="0 0 300 75"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
        >
          <path d="M30 4V72M120 4V72M210 4V72" stroke-dasharray="3 4" opacity=".45" />
          <path d="M0 31H30V11H75V31H120V11H165V31H210V11H255V31H300" stroke-width="2" />
          <path
            d="M0 65H41L54 46H132L145 65H220L233 46H300M0 46H41L54 65H132L145 46H220L233 65H300"
            opacity=".6"
            stroke-width="1.5"
          />
        </svg>
      </section>
      <section v-if="picker === 'review_sdc'" class="checks">
        <FrontendSdcEditor
          :root="root"
          :disabled="locked"
          :current="draft.review_sdc"
          :draft="generatedSdc"
          @select="useSdc"
          @back="picker = undefined"
        />
      </section>
      <section v-else-if="picker === 'review_liberty'" class="checks">
        <FrontendLibraryPicker
          :current="draft.review_liberty"
          :disabled="locked"
          @select="setFile('review_liberty', $event)"
          @back="picker = undefined"
        />
      </section>
      <section v-else class="checks">
        <div class="switcher">
          <h3>{{ showTools ? ui('Review tools') : t('frontendReviewChecks') }}</h3>
          <button type="button" :disabled="toolBusy" @click="showTools = !showTools">
            <i
              aria-hidden="true"
              :class="showTools ? 'ri-arrow-left-line' : 'ri-tools-line'"
            ></i>
            {{ ui(showTools ? 'Checks' : 'Manage tools') }}
          </button>
        </div>
        <FrontendReviewTools
          v-if="showTools"
          v-model:busy="toolBusy"
          :checks="checks"
          :warnings="warnings"
          :disabled="disabled || readOnly || saving"
          :recheck="recheck"
        />
        <template v-else>
          <div v-for="row in rows" :key="row.name" class="item">
            <i aria-hidden="true" :class="row.icon"></i>
            <div>
              <strong>{{ ui(row.name) }}</strong>
              <small
                >{{ ui(row.hint)
                }}<span v-if="warnings[row.tool]" :title="warnings[row.tool]">
                  {{ ui('· Tool unavailable') }}</span
                ></small
              >
            </div>
            <input
              v-if="'key' in row"
              :id="row.key"
              type="checkbox"
              role="switch"
              :aria-label="ui(row.name)"
              v-model="draft[row.key]"
              :disabled="locked || full"
            />
            <span v-else class="auto">{{ ui(row.auto) }}</span>
          </div>
        </template>
      </section>
    </div>
    <template #footer v-if="previous">
      <footer>
        <div v-if="readOnly">
          {{ ui('Saved CLI runs are read only. Edit the project for a new run.') }}
        </div>
        <div v-else-if="picker && !error">
          {{
            t(picker === 'review_sdc' ? 'frontendSdcPending' : 'frontendLibraryPending')
          }}
        </div>
        <div v-else-if="error || problem" role="alert">
          <i aria-hidden="true" class="ri-alert-line"></i> {{ ui(error || problem) }}
        </div>
        <div v-else-if="disabled">{{ ui('Wait for the workspace to become idle.') }}</div>
        <div v-else-if="full && (saving || toolBusy)" role="status">
          {{ ui('Checking files and tools…') }}
        </div>
        <div v-else-if="full && diagnostics" role="alert">{{ ui(diagnostics) }}</div>
        <div v-else-if="full">{{ ui('Runs RTL Review only.') }}</div>
        <div v-else-if="toolError" :title="toolError">
          {{ ui('Tool status unavailable') }}
        </div>
        <div v-else>
          <i aria-hidden="true" class="ri-information-line"></i>
          {{ ui('Tool status reflects saved settings.') }}
        </div>
        <button :disabled="saving || toolBusy" @click="emit('close')">
          {{ readOnly || persisted ? ui('Close') : ui('Cancel') }}
        </button>
        <template v-if="!readOnly">
          <button
            v-if="!full"
            :disabled="locked || !!picker || !!problem || !dirty"
            @click="save(false)"
          >
            {{ ui('Save') }}
          </button>
          <button
            class="primary"
            :disabled="locked || !!picker || !!problem"
            @click="save(true)"
          >
            <i aria-hidden="true" class="ri-play-fill"></i
            >{{
              full
                ? dirty
                  ? ui('Save & run all 7')
                  : ui('Retry all 7')
                : dirty
                  ? ui('Save & run')
                  : ui('Run review')
            }}
          </button>
        </template>
      </footer>
    </template>
  </Dialog>
</template>
<script setup lang="ts">
import { ui } from '@/i18n/messages'
import { computed, ref, shallowRef, onMounted, nextTick, onBeforeUnmount } from 'vue'
import FrontendSdcEditor from './FrontendSdcEditor.vue'
import FrontendLibraryPicker from './FrontendLibraryPicker.vue'
import { describeLibrary, parseLibrary } from './reviewLibraries'
import { useI18n } from '@/i18n'
import FrontendReviewTools from './FrontendReviewTools.vue'
import Dialog from 'primevue/dialog'
import {
  frontendReviewSettings,
  joinLocalPath,
  type FrontendSdc,
  reviewInputError,
  reviewSettingKeys,
  type FrontendReviewSettings,
} from '@ecos-studio/shared'
import { resolveWorkspaceStepInfoApi } from '@/api/workspaceResources'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{
  root: string
  topModule?: string
  disabled: boolean
  initialFocus?: string
}>()
const emit = defineEmits<{ close: []; saved: [run: boolean]; persisted: [] }>()
const full = props.initialFocus === 'all'
const layout = ref<HTMLElement>()
const persisted = ref(false)
let disposed = false
onBeforeUnmount(() => {
  disposed = true
})
const draft = ref(frontendReviewSettings({}))
const previous = ref<FrontendReviewSettings>()
const { t } = useI18n()
const picker = ref<'review_liberty' | 'review_sdc'>()
const generatedSdc = shallowRef<FrontendSdc>()
const librarySummary = computed(() => {
  const file = draft.value.review_liberty.replace(/^pdk:/, '').split(/[\\/]/).pop()
  const spec = file && parseLibrary(file)
  return spec ? describeLibrary(spec) : ''
})
const showTools = ref(props.initialFocus === 'tools')
const toolBusy = ref(false)
const checks = ref<Record<string, { status: string; path?: string }>>({})
const warnings = ref<Record<string, string>>({})
const error = ref('')
const toolError = ref('')
const saving = ref(false)
const readOnly = ref(false)
const locked = computed(
  () => saving.value || toolBusy.value || readOnly.value || props.disabled,
)
const dirty = computed(() =>
  reviewSettingKeys.some((key) => previous.value?.[key] !== draft.value[key]),
)
const problem = computed(() => {
  if (full && !draft.value.review_sdc && !draft.value.review_liberty)
    return 'Choose clock constraints (SDC) and a Liberty library.'
  return reviewInputError(draft.value)
})

// Doctor only reports conditional dependencies after the corresponding settings are saved.
const diagnostics = computed(() => {
  if (toolError.value) return toolError.value
  const required: Record<string, string> = {
    yosys: 'Yosys',
    clockcross: 'ClockCross',
    'rtl-buddy-cdc': 'rtl-buddy-cdc',
    eqy: 'EQY',
    make: 'Make',
    sta: 'OpenSTA',
    'review.sdc': 'SDC',
    'review.liberty': 'Liberty',
  }
  if (draft.value.review_power_vcd) required['review.power_vcd'] = 'VCD'
  const absent = Object.entries(required)
    .filter(([id]) => !checks.value[id])
    .map(([, name]) => name)
  const failed = Object.keys(warnings.value).filter((id) => {
    const file = files.find((item) => item.check === id)
    if (file && draft.value[file.key] !== previous.value?.[file.key]) return false
    return (
      id in required || id.startsWith('review.') || checks.value[id]?.status === 'fail'
    )
  })
  if (failed.length)
    return ui(
      'Check {0}. {1}',
      failed.map((id) => required[id] || id).join(', '),
      warnings.value[failed[0]],
    )
  if (!dirty.value && absent.length)
    return ui('No diagnostic result for {0}. Recheck tools.', absent.join(', '))
  return ''
})
const files = [
  {
    key: 'review_sdc',
    check: 'review.sdc',
    label: 'Clock constraints',
    extension: 'sdc',
    placeholder: 'Select an SDC file',
    hint: 'Defines clocks for crossing and timing checks.',
  },
  {
    key: 'review_liberty',
    check: 'review.liberty',
    label: 'Liberty library',
    extension: 'lib',
    placeholder: 'Select .lib or enter pdk:name.lib',
    hint: 'Enables cell mapping and area estimation.',
  },
  {
    key: 'review_power_vcd',
    check: 'review.power_vcd',
    label: 'Switching activity',
    extension: 'vcd',
    placeholder: 'Optional VCD file',
    hint: 'Leave both VCD fields empty for estimated activity.',
  },
] as const
const rows = computed(
  () =>
    [
      {
        name: 'Yosys structure',
        icon: 'ri-node-tree',
        tool: 'yosys',
        hint: 'Structural precheck',
        auto: 'Auto',
      },
      {
        name: 'ClockCross CDC / RDC',
        icon: 'ri-shuffle-line',
        tool: 'clockcross',
        hint: 'Clock and reset crossings',
        auto: 'Auto',
      },
      {
        name: 'rtl-buddy-cdc',
        icon: 'ri-git-branch-line',
        tool: 'rtl-buddy-cdc',
        hint: 'Advisory · Uses SDC',
        key: 'review_rtl_buddy_cdc',
      },
      {
        name: 'Mapping & area',
        icon: 'ri-cpu-line',
        tool: 'yosys',
        hint: 'Yosys / ABC · Uses Liberty',
        auto: draft.value.review_liberty ? 'Auto' : full ? 'Needs Liberty' : 'Off',
      },
      {
        name: 'EQY equivalence',
        icon: 'ri-scales-line',
        tool: 'eqy',
        hint: 'Requires Liberty',
        key: 'review_equivalence',
      },
      {
        name: 'OpenSTA timing',
        icon: 'ri-timer-line',
        tool: 'sta',
        hint: 'Requires Liberty and SDC',
        key: 'review_timing',
      },
      {
        name: 'OpenSTA power',
        icon: 'ri-flashlight-line',
        tool: 'sta',
        hint: 'Requires Liberty and SDC',
        key: 'review_power',
      },
    ] as const,
)

async function recheck() {
  const result = await resolveWorkspaceStepInfoApi({
    step: 'review',
    id: 'frontend_review_settings',
  })
  if (result.response !== 'available')
    throw new Error(result.message.join(' ') || 'Review settings unavailable.')
  const info = result.info
  if (info.root !== props.root || !info.settings || typeof info.settings !== 'object')
    throw new Error('Reopen Review setup in the active workspace.')
  readOnly.value = info.readOnly === true
  toolError.value = String(info.toolError || '')
  warnings.value = {}
  checks.value = {}
  if (Array.isArray(info.tools))
    for (const tool of info.tools) {
      checks.value[tool.check] = tool
      if (tool.status !== 'pass')
        warnings.value[tool.check] =
          tool.error || tool.remediation_cmd || tool.remediation || tool.status
    }
  const saved = frontendReviewSettings(info.settings as Record<string, unknown>)
  if (!previous.value) {
    previous.value = saved
    draft.value = { ...saved }
    if (full && !readOnly.value)
      Object.assign(draft.value, {
        review_rtl_buddy_cdc: true,
        review_equivalence: true,
        review_timing: true,
        review_power: true,
      })
  } else {
    if (full && reviewSettingKeys.some((key) => saved[key] !== previous.value?.[key]))
      throw new Error('Settings changed. Reopen Review setup.')
    if (toolError.value) throw new Error(toolError.value)
  }
}

async function load() {
  error.value = ''
  try {
    await recheck()
    if (disposed || locked.value) return
    if (full && !dirty.value && !problem.value && !diagnostics.value) {
      await save(true)
      return
    }
    if (props.initialFocus === 'review_sdc' || props.initialFocus === 'review_liberty')
      picker.value = props.initialFocus
    await nextTick()
    const focus = full
      ? files.find(
          (file) =>
            file.key !== 'review_power_vcd' &&
            (!draft.value[file.key] || warnings.value[file.check]),
        )?.key
      : props.initialFocus
    if (focus?.startsWith('review_')) {
      const target = layout.value?.querySelector<HTMLInputElement>('#' + focus)
      if (target) {
        // PrimeVue restores focus after the enter transition. Settings may
        // resolve on either side of it, so both paths need the same target.
        target.autofocus = true
        target.focus()
      }
    }
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}
onMounted(load)

function togglePicker(key: (typeof files)[number]['key']) {
  if (key !== 'review_power_vcd') picker.value = picker.value === key ? undefined : key
}

function manualFile(key: (typeof files)[number]['key']) {
  if (key === 'review_sdc') generatedSdc.value = undefined
  if (picker.value === key) picker.value = undefined
}

function useSdc(spec: FrontendSdc) {
  if (locked.value || disposed) return
  generatedSdc.value = spec
  draft.value.review_sdc = joinLocalPath(
    props.root,
    'home/review-' + crypto.randomUUID() + '.sdc',
  )
  error.value = ''
  picker.value = undefined
}

function setFile(key: (typeof files)[number]['key'], path: string) {
  if (locked.value || disposed) return
  draft.value[key] = path
  manualFile(key)
  error.value = ''
}

async function pick(file: (typeof files)[number]) {
  error.value = ''
  try {
    const path = await getDesktopApi().dialog.pickFiles({
      multiple: false,
      title: ui('Choose {0}', ui(file.label)),
      filters: [{ name: ui(file.label), extensions: [file.extension] }],
    })
    if (path?.[0]) setFile(file.key, path[0])
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function save(run: boolean) {
  if (!previous.value || locked.value || picker.value || problem.value) return
  saving.value = true
  error.value = ''
  try {
    await getDesktopApi().workspace.updateFrontendReview({
      root: props.root,
      previous: { ...previous.value },
      settings: { ...draft.value },
      ...(generatedSdc.value ? { generatedSdc: generatedSdc.value } : {}),
    })
    if (disposed) return
    generatedSdc.value = undefined
    const needsConstraints = draft.value.review_timing || draft.value.review_power
    if (full || (run && needsConstraints)) {
      if (dirty.value) {
        previous.value = { ...draft.value }
        persisted.value = true
      }
      await recheck()
      const invalid = full
        ? diagnostics.value
        : warnings.value['review.sdc'] || warnings.value['review.liberty']
      if (disposed || readOnly.value || props.disabled || invalid) {
        if (!disposed && persisted.value) emit('persisted')
        return
      }
    }
    emit('saved', run)
  } catch (e) {
    if (!disposed && persisted.value) emit('persisted')
    error.value = e instanceof Error ? e.message : String(e)
  } finally {
    saving.value = false
  }
}
</script>
<style scoped>
.heading,
.layout,
footer,
.item,
.path,
button {
  display: flex;
  align-items: center;
  color: var(--text-primary);
  font-size: 13px;
}
.heading {
  font-size: 17px;
  gap: 10px;
  font-weight: 650;
}
.heading i {
  color: var(--accent-color);
  font-size: 21px;
}
code {
  font-size: 12px;
  color: var(--text-secondary);
  border-left: 1px solid var(--border-color);
  padding-left: 12px;
  max-width: 40vw;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.layout {
  display: grid;
  grid-template-columns: 43% 1fr;
  align-items: stretch;
  border-block: 1px solid var(--border-color);
}
section {
  padding: 20px 24px;
  min-width: 0;
}
.inputs {
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-color);
}
h3 {
  margin: 0;
  color: var(--text-secondary);
  font-size: 11px;
  letter-spacing: 1.2px;
  text-transform: uppercase;
  font-weight: 650;
}
.preflight {
  margin: 12px 0 0;
  padding: 9px 11px;
  border-radius: 6px;
  background: var(--accent-soft);
  color: var(--text-secondary);
  font-size: 12px;
  line-height: 1.45;
}
.preflight strong {
  display: block;
  color: var(--accent-ink);
  margin-bottom: 3px;
}
.item:focus-within {
  background: var(--accent-soft);
}
input[role='switch']:focus-visible {
  outline: 2px solid var(--accent-ink);
  outline-offset: 3px;
}
.field {
  margin-top: 20px;
}
.path {
  margin: 7px 0;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 7px;
  padding: 0 3px 0 10px;
}
.path:focus-within {
  border-color: var(--accent-color);
}
.path {
  position: relative;
}
.path span {
  position: absolute;
  left: 10px;
  right: 66px;
  pointer-events: none;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
  font-size: 12px;
}
.path:has(input:focus) span {
  display: none;
}
.path.selected:not(:has(input:focus)) input {
  opacity: 0;
}
.path input {
  flex: 1;
  min-width: 0;
  padding: 0;
  background: transparent;
  border: 0;
  outline: none;
  color: inherit;
  font-size: 12px;
  height: 35px;
}
.path button {
  border: 0;
  padding: 0 6px;
  height: 28px;
  font-size: 16px;
  color: var(--text-secondary);
}
svg {
  color: var(--accent-color);
  margin-top: auto;
  padding-top: 18px;
  opacity: 0.7;
  width: 100%;
}
.item {
  gap: 12px;
  padding: 9px 0;
}
.field-head,
.switcher {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
}
.field-head button {
  height: 22px;
  padding: 0 3px;
  font-size: 12px;
  border: 0;
  color: var(--accent-ink);
}
.field-head button:hover:enabled,
.field-head button[aria-expanded='true'] {
  background: var(--accent-soft);
}
.switcher button {
  font-size: 12px;
  color: var(--accent-ink);
  height: 27px;
  padding: 0 9px;
}
.item:last-child {
  padding-bottom: 0;
}
.item + .item {
  border-top: 1px solid var(--border-color);
}
.item i {
  font-size: 18px;
  color: var(--text-secondary);
}
.item div {
  flex: 1;
}
strong,
label {
  font-weight: 600;
}
small {
  overflow-wrap: anywhere;
  display: block;
  color: var(--text-secondary);
  font-size: 11.5px;
  line-height: 1.45;
  margin-top: 2px;
}
small span,
[role='alert'] {
  color: var(--warn-color);
}
.auto {
  font-size: 12px;
  color: var(--text-secondary);
}
input[role='switch'] {
  appearance: none;
  cursor: pointer;
  width: 32px;
  height: 18px;
  padding: 2px;
  margin: 0;
  border-radius: 10px;
  background: color-mix(in srgb, var(--text-secondary) 50%, transparent);
}
input[role='switch']::before {
  content: '';
  display: block;
  width: 14px;
  height: 14px;
  background: white;
  border-radius: 50%;
  box-shadow: 0 1px 3px #0002;
}
input[role='switch']:checked {
  background: var(--accent-color);
}
input[role='switch']:checked::before {
  transform: translateX(14px);
}
footer {
  width: 100%;
  gap: 8px;
  padding: 15px 22px;
}
footer div {
  flex: 1;
  font-size: 12px;
  text-align: left;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
  padding-right: 8px;
  max-height: 6em;
  overflow: auto;
}
button {
  justify-content: center;
  gap: 6px;
  background: transparent;
  cursor: pointer;
  border: 1px solid var(--border-color);
  border-radius: 7px;
  height: 33px;
  padding: 0 13px;
  font-weight: 550;
  white-space: nowrap;
}
button:hover:enabled {
  background: var(--bg-secondary);
}
.primary {
  background: var(--accent-action);
  color: var(--accent-text);
  border-color: transparent;
}
.primary:hover:enabled {
  background: var(--accent-action-hover);
}
button:focus-visible {
  outline: 2px solid var(--accent-ink);
  outline-offset: 2px;
}
button:disabled,
input[role='switch']:disabled {
  opacity: 0.5;
  cursor: default;
}
.loading {
  padding: 26px;
}
@media (max-width: 760px) {
  .layout {
    grid-template-columns: 1fr;
  }
  svg {
    display: none;
  }
  footer {
    flex-wrap: wrap;
  }
  footer div {
    flex-basis: 100%;
  }
}
</style>
