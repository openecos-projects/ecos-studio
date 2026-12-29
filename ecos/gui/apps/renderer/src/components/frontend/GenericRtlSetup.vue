<template>
  <div class="space-y-5">
    <div>
      <p class="mt-1 text-sm text-(--text-secondary)">
        Prepare → RTL Review → Elaboration → Lint. Add automatic stimulus or a
        verification suite to run simulation after lint.
      </p>
    </div>
    <div class="grid gap-4 sm:grid-cols-2">
      <label class="space-y-2 text-sm text-(--text-primary)">
        <span>{{ ui('Top Module') }} <span class="text-red-500">*</span></span>
        <input
          v-model.trim="topModule"
          class="rtl-input"
          :placeholder="ui('e.g. simple_counter')"
        />
      </label>
      <label class="space-y-2 text-sm text-(--text-primary)">
        <span>{{ ui('Clock Port (optional)') }}</span>
        <input v-model.trim="clock" class="rtl-input" :placeholder="ui('e.g. clk')" />
      </label>
      <label class="space-y-2 text-sm text-(--text-primary)">
        <span>{{ ui('Target Frequency (MHz)') }}</span>
        <input v-model.number="frequency" class="rtl-input" type="number" min="1" />
      </label>
    </div>
    <section
      v-if="!managedSources"
      class="rounded-xl border border-(--border-color) bg-(--bg-secondary)/30 p-5"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h4 class="font-semibold text-(--text-primary)">{{ ui('Design Sources') }}</h4>
        <fieldset class="flex flex-wrap gap-2" :disabled="scanning">
          <button type="button" class="rtl-button" @click="pickFilelist">
            {{ ui('Choose Filelist') }}
          </button>
          <button type="button" class="rtl-button" @click="pickSources">
            {{ ui('Choose RTL Files') }}
          </button>
          <button type="button" class="rtl-button" @click="pickFolders">
            <i class="ri-folder-add-line" aria-hidden="true"></i>
            {{ scanning ? ui('Scanning…') : ui('Add Folders') }}
          </button>
        </fieldset>
      </div>
      <p v-if="scanError" class="mt-2 text-sm text-red-400" role="alert">
        {{ scanError }}
      </p>
      <template v-if="!filelist">
        <div
          class="mt-4 flex flex-wrap items-center gap-x-6 gap-y-2 text-sm text-(--text-primary)"
        >
          <div class="flex items-center gap-2" role="group" :aria-label="ui('Import as')">
            <span class="text-(--text-secondary)">{{ ui('Import as') }}</span>
            <div class="inline-flex rounded-lg border border-(--border-color) p-0.5">
              <button
                v-for="mode in ['link', 'copy'] as const"
                :key="mode"
                type="button"
                class="mode-button"
                :aria-pressed="importMode === mode"
                @click="importMode = mode"
              >
                <i
                  :class="mode === 'link' ? 'ri-links-line' : 'ri-file-copy-line'"
                  aria-hidden="true"
                ></i>
                {{ mode === 'link' ? ui('Link') : ui('Copy') }}
              </button>
            </div>
          </div>
          <label class="flex items-center gap-2">
            <input type="checkbox" v-model="preserveStructure" />
            {{ ui('Keep folder structure') }}
          </label>
        </div>
        <p class="mt-2 text-xs text-(--text-secondary)">
          {{
            importMode === 'link'
              ? ui(
                  'Editing a link changes the original file. Removing the link keeps the original.',
                )
              : ui(
                  'Edits to local copies leave the original files unchanged. Include all required headers.',
                )
          }}
          {{
            preserveStructure
              ? ui('Folders are relative to the common source directory.')
              : ui(
                  'Files are grouped into rtl/ and include/. Duplicate names get a number.',
                )
          }}
        </p>
        <p
          v-if="rtlFiles.length"
          class="mt-4 text-xs font-medium text-(--text-secondary)"
          aria-live="polite"
        >
          {{ rtlFiles.length - headers }} RTL · {{ headers }}
          {{ headers === 1 ? ui('header') : ui('headers') }}
        </p>
      </template>
      <p v-else class="mt-2 text-xs text-(--text-secondary)">
        {{ ui('Use this filelist in place. Its paths and order are preserved.') }}
      </p>
      <div v-if="filelist" class="mt-4 flex items-center gap-3">
        <span data-user-content class="min-w-0 flex-1 font-mono text-sm break-all">{{
          filelist
        }}</span>
        <button
          type="button"
          :aria-label="ui('Remove filelist')"
          class="rtl-button"
          @click="filelist = ''"
        >
          {{ ui('Remove') }}
        </button>
      </div>
      <ul v-else-if="rtlFiles.length" class="mt-2 max-h-48 space-y-1 overflow-auto">
        <li v-for="file in rtlFiles" :key="file" class="flex items-center gap-3">
          <span
            data-user-content
            :title="file"
            class="min-w-0 flex-1 truncate font-mono text-sm text-(--text-primary)"
          >
            <bdi dir="ltr">{{ file.split('/').slice(-2).join('/') }}</bdi>
            <span class="ml-3 text-xs text-(--text-secondary)">{{
              file.split('/').slice(0, -2).join('/')
            }}</span>
          </span>
          <button
            type="button"
            :aria-label="ui('Remove {0}', file)"
            class="rtl-button"
            @click="rtlFiles = rtlFiles.filter((item) => item !== file)"
          >
            {{ ui('Remove') }}
          </button>
        </li>
      </ul>
      <p v-else class="mt-4 text-sm text-(--text-secondary)">
        {{ ui('Choose a filelist or add .v, .sv, .vh and .svh files.') }}
      </p>
    </section>
    <section
      class="space-y-3 rounded-xl border border-(--border-color) bg-(--bg-secondary)/30 p-5"
    >
      <div class="flex flex-wrap items-center justify-between gap-3">
        <h4 class="font-semibold text-(--text-primary)">Verification (optional)</h4>
        <button v-if="!generated" type="button" class="rtl-button" @click="pickSuite">
          Choose Suite
        </button>
      </div>
      <label
        v-if="!suite && (!generated || stimulus === 'auto')"
        class="flex items-center gap-2 text-sm text-(--text-primary)"
      >
        <input type="checkbox" :checked="generated" @change="toggleStimulus" />
        Generate automatic stimulus
      </label>
      <div v-if="stimulus === 'auto'" class="space-y-3">
        <div class="grid gap-4 sm:grid-cols-2">
          <label class="space-y-2 text-sm text-(--text-primary)">
            <span>Reset and active level (optional)</span>
            <input
              v-model.trim="reset"
              class="rtl-input"
              placeholder="rst_n:low or reset:high"
            />
          </label>
          <label class="space-y-2 text-sm text-(--text-primary)">
            <span>Output comparison</span>
            <select v-model="reference" class="rtl-input">
              <option value="off">None (sample only)</option>
              <option value="adder">Unsigned adder (a + b → y)</option>
              <option
                v-if="reference !== 'off' && reference !== 'adder'"
                :value="reference"
              >
                {{ reference }}
              </option>
            </select>
          </label>
        </div>
        <p class="text-xs text-(--text-secondary)">
          For sequential RTL, specify the clock above and the reset polarity if present.
          Use a suite for multiple clocks.
          <strong v-if="reference === 'off'"
            >Sampling alone does not check output correctness.</strong
          >
        </p>
      </div>
      <p v-else-if="generated" class="text-xs text-(--text-secondary)">
        Configured stimulus · {{ stimulus }}
      </p>
      <p v-else class="text-xs text-(--text-secondary)">
        Select a trusted ECC-FE JSON suite. It can run test code. Keep its testbenches,
        headers and dependencies relative to the suite file.
      </p>
      <div v-if="suite" class="flex items-center gap-3">
        <span class="min-w-0 flex-1 font-mono text-sm break-all">{{ suite }}</span>
        <button
          type="button"
          aria-label="Remove suite"
          class="rtl-button"
          @click="removeSuite"
        >
          Remove
        </button>
      </div>
      <label v-if="suite" class="flex items-center gap-2 text-sm text-(--text-primary)">
        <input v-model="strict" type="checkbox" />
        Require parameter checks and explicit pass evidence
      </label>
      <label class="block space-y-2 text-sm text-(--text-primary)">
        <span>Design parameters (one NAME=value per line)</span>
        <textarea
          :value="overrides.join('\n')"
          rows="2"
          class="rtl-input font-mono"
          placeholder="WIDTH=8"
          @change="setOverrides"
        />
      </label>
    </section>
    <ul v-if="issues.length" class="space-y-2 text-sm text-red-400" aria-live="polite">
      <li v-for="issue in issues" :key="issue">{{ issue }}</li>
    </ul>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { ui } from '@/i18n/messages'

import { getDesktopApi } from '@/platform/desktop'

defineProps<{ issues: string[]; managedSources?: boolean }>()
const topModule = defineModel<string>('topModule', { required: true })
const clock = defineModel<string>('clock', { required: true })
const frequency = defineModel<number>('frequency', { required: true })
const filelist = defineModel<string>('filelist', { default: '' })
const rtlFiles = defineModel<string[]>('rtlFiles', { required: true })

const importMode = defineModel<'link' | 'copy'>('importMode', { default: 'link' })
const preserveStructure = defineModel<boolean>('preserveStructure', { default: true })
const scanning = defineModel<boolean>('scanning', { default: false })
const scanError = ref('')
const headers = computed(
  () => rtlFiles.value.filter((path) => /\.s?vh$/i.test(path)).length,
)

const stimulus = defineModel<string>('stimulus', { default: 'off' })
const reset = defineModel<string>('reset', { default: '' })
const reference = defineModel<string>('reference', { default: 'off' })
const generated = computed(() => Boolean(stimulus.value && stimulus.value !== 'off'))

function toggleStimulus(event: Event) {
  const enabled = (event.target as HTMLInputElement).checked
  stimulus.value = enabled ? 'auto' : 'off'
  if (!enabled) {
    reset.value = ''
    reference.value = 'off'
  }
}

const suite = defineModel<string>('suite', { default: '' })
const strict = defineModel<boolean>('strict', { default: false })
const overrides = defineModel<string[]>('overrides', { default: () => [] })

function setOverrides(event: Event) {
  overrides.value = (event.target as HTMLTextAreaElement).value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
}

async function pickSuite() {
  const paths = await getDesktopApi().dialog.pickFiles({
    title: 'Select RTL Verification Suite',
    multiple: false,
    filters: [{ name: 'Verification suite', extensions: ['json'] }],
  })
  if (!paths?.[0]) return
  if (!suite.value) strict.value = true
  suite.value = paths[0]
}

function removeSuite() {
  suite.value = ''
  strict.value = false
}

async function pickFolders() {
  scanning.value = true
  scanError.value = ''
  try {
    const picked = await getDesktopApi().dialog.pickRtlSources({
      title: 'Add RTL Folders',
      frontendFolders: true,
    })
    if (!picked) return
    if (!picked.files.length) {
      scanError.value = 'No .v, .sv, .vh or .svh files found in the selected folders.'
      return
    }
    addFiles(picked.files)
  } catch (error) {
    scanError.value = error instanceof Error ? error.message : String(error)
  } finally {
    scanning.value = false
  }
}

async function pickFilelist() {
  const selected = await getDesktopApi().dialog.pickFiles({
    title: ui('Select RTL Filelist'),
    multiple: false,
    filters: [{ name: 'Filelists', extensions: ['f', 'fl', 'filelist'] }],
  })
  if (!selected?.[0]) return
  scanError.value = ''
  importMode.value = 'link'
  preserveStructure.value = true
  filelist.value = selected[0]
  rtlFiles.value = []
}

async function pickSources() {
  const selected = await getDesktopApi().dialog.pickFiles({
    title: ui('Select RTL Sources'),
    multiple: true,
    filters: [{ name: 'Verilog / SystemVerilog', extensions: ['v', 'sv', 'vh', 'svh'] }],
  })
  if (!selected?.length) return
  addFiles(selected)
}

function addFiles(selected: string[]) {
  scanError.value = ''
  rtlFiles.value = [...new Set([...rtlFiles.value, ...selected])]
  filelist.value = ''
}
</script>

<style scoped>
.mode-button {
  padding: 4px 12px;
  border-radius: 6px;
  color: var(--text-secondary);
}
.mode-button[aria-pressed='true'] {
  color: var(--accent-color);
  background: color-mix(in srgb, var(--accent-color) 14%, transparent);
  font-weight: 600;
}
input[type='checkbox'] {
  accent-color: var(--accent-color);
}
.rtl-input {
  display: block;
  width: 100%;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  background: var(--bg-secondary);
  padding: 10px 12px;
  color: var(--text-primary);
}
.rtl-input:focus {
  outline: 1px solid var(--accent-color);
}
.rtl-button {
  flex-shrink: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  padding: 6px 12px;
  font-size: 12px;
  color: var(--text-primary);
}
.rtl-button:hover {
  background: var(--bg-secondary);
}
</style>
