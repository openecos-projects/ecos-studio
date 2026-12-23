<template>
  <Dialog
    visible
    modal
    :draggable="false"
    :closable="!saving && !toolBusy"
    :close-on-escape="!saving && !toolBusy"
    aria-label="Review setup"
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
        <i aria-hidden="true" class="ri-equalizer-line"></i> Review setup
        <code v-if="topModule">{{ topModule }}</code>
      </div>
    </template>
    <div v-if="!previous" class="loading" :role="error ? 'alert' : 'status'">
      {{ error || 'Reading workspace settings and checking tools…' }}
      <button v-if="error" @click="load">Retry</button>
    </div>
    <div v-else class="layout">
      <section class="inputs">
        <h3>Design inputs</h3>
        <template v-for="file in files" :key="file.key">
          <div v-if="file.key !== 'review_power_vcd' || draft.review_power" class="field">
            <label :for="file.key">{{ file.label }}</label>
            <div class="path" :class="{ selected: draft[file.key] }">
              <span v-if="draft[file.key]" aria-hidden="true">{{
                draft[file.key].split(/[\\/]/).pop()
              }}</span>
              <input
                :id="file.key"
                v-model.trim="draft[file.key]"
                :title="draft[file.key]"
                :placeholder="file.placeholder"
                :disabled="locked"
                @focus="($event.target as HTMLInputElement).select()"
              />
              <button
                v-if="draft[file.key]"
                :aria-label="'Clear ' + file.label"
                :disabled="locked"
                @click="draft[file.key] = ''"
              >
                <i aria-hidden="true" class="ri-close-line"></i>
              </button>
              <button
                :aria-label="'Choose ' + file.label"
                :disabled="locked"
                @click="pick(file)"
              >
                <i aria-hidden="true" class="ri-folder-open-line"></i>
              </button>
            </div>
            <small
              v-if="draft[file.key] === previous[file.key] && warnings[file.check]"
              role="alert"
              :title="warnings[file.check]"
              >Saved file missing or invalid</small
            >
            <small v-else>{{ file.hint }}</small>
          </div>
        </template>
        <div v-if="draft.review_power" class="field">
          <label for="review_power_scope">VCD scope</label>
          <div class="path">
            <input
              id="review_power_scope"
              v-model.trim="draft.review_power_scope"
              :disabled="locked"
              placeholder="tb/dut"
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
      <section class="checks">
        <div class="switcher">
          <h3>{{ showTools ? 'Review tools' : 'Review checks' }}</h3>
          <button type="button" :disabled="toolBusy" @click="showTools = !showTools">
            <i
              aria-hidden="true"
              :class="showTools ? 'ri-arrow-left-line' : 'ri-tools-line'"
            ></i>
            {{ showTools ? 'Checks' : 'Manage tools' }}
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
              <strong>{{ row.name }}</strong>
              <small
                >{{ row.hint
                }}<span v-if="warnings[row.tool]" :title="warnings[row.tool]">
                  · Tool unavailable</span
                ></small
              >
            </div>
            <input
              v-if="'key' in row"
              type="checkbox"
              role="switch"
              :aria-label="row.name"
              v-model="draft[row.key]"
              :disabled="locked"
            />
            <span v-else class="auto">{{ row.auto }}</span>
          </div>
        </template>
      </section>
    </div>
    <template #footer v-if="previous">
      <footer>
        <div v-if="error || problem" role="alert">
          <i aria-hidden="true" class="ri-alert-line"></i> {{ error || problem }}
        </div>
        <div v-else-if="readOnly">
          Saved CLI runs are read only. Edit the project for a new run.
        </div>
        <div v-else-if="disabled">Wait for the workspace to become idle.</div>
        <div v-else-if="toolError" :title="toolError">Tool status unavailable</div>
        <div v-else>
          <i aria-hidden="true" class="ri-information-line"></i> Tool status reflects
          saved settings.
        </div>
        <button :disabled="saving || toolBusy" @click="emit('close')">
          {{ readOnly ? 'Close' : 'Cancel' }}
        </button>
        <template v-if="!readOnly">
          <button :disabled="locked || !!problem || !dirty" @click="save(false)">
            Save
          </button>
          <button class="primary" :disabled="locked || !!problem" @click="save(true)">
            <i aria-hidden="true" class="ri-play-fill"></i
            >{{ dirty ? 'Save & run' : 'Run review' }}
          </button>
        </template>
      </footer>
    </template>
  </Dialog>
</template>
<script setup lang="ts">
import { computed, ref, onMounted } from 'vue'
import FrontendReviewTools from './FrontendReviewTools.vue'
import Dialog from 'primevue/dialog'
import {
  frontendReviewSettings,
  reviewInputError,
  reviewSettingKeys,
  type FrontendReviewSettings,
} from '@ecos-studio/shared'
import { resolveWorkspaceStepInfoApi } from '@/api/workspaceResources'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{ root: string; topModule?: string; disabled: boolean }>()
const emit = defineEmits<{ close: []; saved: [run: boolean] }>()
const draft = ref(frontendReviewSettings({}))
const previous = ref<FrontendReviewSettings>()
const showTools = ref(false)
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
const problem = computed(() => reviewInputError(draft.value))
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
        auto: draft.value.review_liberty ? 'Auto' : 'Off',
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
  if (!previous.value) {
    previous.value = frontendReviewSettings(info.settings as Record<string, unknown>)
    draft.value = { ...previous.value }
  } else if (toolError.value) throw new Error(toolError.value)
}

async function load() {
  error.value = ''
  try {
    await recheck()
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}
onMounted(load)

async function pick(file: (typeof files)[number]) {
  error.value = ''
  try {
    const path = await getDesktopApi().dialog.pickFiles({
      multiple: false,
      title: 'Choose ' + file.label,
      filters: [{ name: file.label, extensions: [file.extension] }],
    })
    if (path?.[0]) draft.value[file.key] = path[0]
  } catch (e) {
    error.value = e instanceof Error ? e.message : String(e)
  }
}

async function save(run: boolean) {
  if (!previous.value || locked.value || problem.value) return
  saving.value = true
  error.value = ''
  try {
    await getDesktopApi().workspace.updateFrontendReview({
      root: props.root,
      previous: { ...previous.value },
      settings: { ...draft.value },
    })
    emit('saved', run)
  } catch (e) {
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
.switcher {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 4px;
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
