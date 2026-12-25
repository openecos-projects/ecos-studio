<script setup lang="ts">
import { computed, ref, onBeforeUnmount } from 'vue'
import type { FrontendInputs, FrontendInput } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import FrontendFileTabs from './FrontendFileTabs.vue'
import FrontendSourceManager from './FrontendSourceManager.vue'
import FrontendInputTree from './FrontendInputTree.vue'
import FrontendInputCode from './FrontendInputCode.vue'

const props = defineProps<{ inputs: FrontendInputs }>()
const emit = defineEmits<{
  back: []
  openRun: [path: string]
  updated: [inputs: FrontendInputs]
}>()
const manager = ref<InstanceType<typeof FrontendSourceManager>>()
const view = ref<'files' | 'inputs' | 'sources'>(
  props.inputs.selection?.revision ? 'files' : 'inputs',
)
function canLeave() {
  return manager.value?.canLeave() ?? true
}
function saved(inputs: FrontendInputs) {
  request++
  active.value = undefined
  text.value = undefined
  loading.value = false
  error.value = ''
  emit('updated', inputs)
}
const active = ref<FrontendInput>()
const run = ref(props.inputs.runs[0])
const text = ref<string>()
const error = ref('')
const loading = ref(false)
const sources = computed(() =>
  props.inputs.files.filter((item) => item.role === 'source'),
)
const missing = computed(() =>
  props.inputs.files.filter((item) => item.role === 'missing'),
)
const filelists = computed(() =>
  props.inputs.files.filter((item) => item.role === 'filelist'),
)
let request = 0
onBeforeUnmount(() => {
  request++
  void getDesktopApi().workspace.closeFrontendPreview(props.inputs.root)
})
function short(path: string) {
  return path.startsWith(props.inputs.root + '/')
    ? path.slice(props.inputs.root.length + 1)
    : path
}
async function select(file: FrontendInput) {
  const id = ++request
  active.value = file
  text.value = undefined
  error.value = ''
  loading.value = false
  if (
    !['source', 'header', 'filelist', 'constraint', 'testbench'].includes(file.role) ||
    !/\.(s?vh?|fl?|filelist|sdc)$/i.test(file.path)
  )
    return
  loading.value = true
  try {
    const value = await getDesktopApi().workspace.previewFrontendInput(file.path)
    if (request === id) text.value = value
  } catch (e) {
    if (request === id) error.value = e instanceof Error ? e.message : String(e)
  } finally {
    if (request === id) loading.value = false
  }
}
</script>
<template>
  <main class="project-preview" aria-label="Frontend project">
    <header>
      <button class="back" type="button" @click="canLeave() && $emit('back')">
        <i class="ri-arrow-left-line"></i> Frontend
      </button>
      <div class="title">
        <h1>{{ inputs.design }}</h1>
        <small :title="inputs.root">{{ inputs.root }}</small>
      </div>
      <span
        >Top <b>{{ inputs.top || '—' }}</b></span
      >
      <span
        >Clock <b>{{ inputs.clock || '—' }}</b></span
      >
      <span
        >{{ inputs.runs.length }} {{ inputs.runs.length === 1 ? 'run' : 'runs' }}</span
      >
      <template v-if="inputs.runs.length">
        <select v-model="run" aria-label="Saved run">
          <option v-for="id in inputs.runs" :key="id">{{ id }}</option>
        </select>
        <button
          class="primary"
          @click="canLeave() && $emit('openRun', inputs.root + '/runs/' + run)"
        >
          Open run
        </button>
      </template>
    </header>
    <aside>
      <FrontendFileTabs
        v-if="inputs.selection"
        v-model="view"
        :pending="manager?.pending"
      />
      <h2 v-else>Project inputs</h2>
      <FrontendSourceManager
        v-if="inputs.selection"
        v-show="view === 'files'"
        ref="manager"
        :key="inputs.selection.revision ?? inputs.root"
        :inputs="inputs"
        :active="active?.path"
        @select="select"
        @saved="saved"
      />
      <FrontendInputTree
        v-show="view === 'inputs'"
        :inputs="inputs"
        :active="active?.path"
        @select="select"
      />
    </aside>
    <article v-if="!active" class="overview">
      <div>
        <i class="ri-cpu-line mark"></i>
        <h2>{{ inputs.top || inputs.design }}</h2>
        <p>
          General RTL · {{ sources.length }} design
          {{ sources.length === 1 ? 'source' : 'sources' }} · {{ filelists.length }}
          {{ filelists.length === 1 ? 'filelist' : 'filelists' }}
        </p>
        <p v-if="missing.length" class="warning">
          {{ missing.length }} missing {{ missing.length === 1 ? 'input' : 'inputs' }}.
          Select an entry to see its filelist.
        </p>
        <button v-if="sources.length" class="primary" @click="select(sources[0])">
          <i class="ri-code-s-slash-line"></i> View {{ sources[0].path.split('/').pop() }}
        </button>
        <p v-if="!inputs.runs.length">
          No saved runs yet. To prepare this project, run the following in its directory.
        </p>
        <code v-if="!inputs.runs.length">ecc-fe run --to prepare</code>
        <p v-else>
          These inputs apply to new runs. Open a saved run to view its workspace and
          results.
        </p>
      </div>
    </article>
    <article v-else class="preview">
      <div class="info">
        <h2>
          {{ active.path.split('/').pop() }}
          <span>{{ active.role === 'missing' ? 'Missing' : 'Read only' }}</span>
        </h2>
        <p>{{ short(active.path) }}</p>
        <p v-if="active.origin">
          {{
            short(active.origin).endsWith('/origin/.rtl_sources.f')
              ? 'Selected RTL files · '
              : 'From '
          }}<code>{{ short(active.origin) }}</code>
        </p>
      </div>
      <p v-if="loading" role="status">Opening file…</p>
      <p v-else-if="error" class="warning" role="alert">{{ error }}</p>
      <FrontendInputCode
        v-else-if="text !== undefined"
        :key="active.path"
        :path="active.path"
        :text="text"
      />
      <p v-else-if="active.role === 'missing'" class="warning">
        Input not found. Check its path or environment variables.
      </p>
      <p v-else>Reference only. This input is not a previewable source file.</p>
    </article>
  </main>
</template>
<style scoped>
.project-preview {
  display: grid;
  grid-template-columns: clamp(290px, 25%, 380px) minmax(0, 1fr);
  grid-template-rows: auto minmax(0, 1fr);
  height: 100%;
  font-size: 13px;
  color: var(--text-primary);
  background: var(--bg-primary);
}
header {
  grid-column: 1/-1;
  display: flex;
  align-items: center;
  gap: 18px;
  flex-wrap: wrap;
  padding: 12px 16px;
  border-bottom: 1px solid var(--border-color);
}
.title {
  flex: 1;
  min-width: 130px;
}
h1,
h2 {
  font-weight: 600;
  font-size: 15px;
}
small {
  display: block;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
header span,
small,
p {
  color: var(--text-secondary);
}
b {
  margin-left: 4px;
  color: var(--text-primary);
}
button,
select {
  padding: 6px 10px;
  border-radius: 5px;
  cursor: pointer;
  border: 1px solid var(--border-color);
  background: var(--bg-secondary);
  max-width: 100%;
  overflow-wrap: anywhere;
}
select {
  max-width: 160px;
}
button:hover {
  border-color: var(--accent-color);
}
.primary {
  background: var(--accent-solid);
  color: var(--accent-text);
  font-weight: 600;
  border-color: transparent;
}
aside {
  min-width: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  background: var(--bg-secondary);
  border-right: 1px solid var(--border-color);
  min-height: 0;
}
aside h2 {
  padding: 14px 12px 0;
  font-size: 13px;
}
article {
  min-height: 0;
  overflow: auto;
}
.overview {
  display: grid;
  place-items: center;
  padding: 24px;
}
.overview > div {
  max-width: 440px;
  text-align: center;
}
.mark {
  font-size: 32px;
  color: var(--accent-color);
}
.overview h2 {
  font-size: 22px;
  margin: 10px 0;
  overflow-wrap: anywhere;
}
.overview button {
  margin: 20px 0 28px;
}
p {
  line-height: 1.65;
  overflow-wrap: anywhere;
}
.overview code {
  display: block;
  margin-top: 10px;
  font-size: 12px;
  background: var(--bg-secondary);
  padding: 9px 12px;
  border: 1px solid var(--border-subtle);
  border-radius: 5px;
  user-select: text;
}
.preview {
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
}
.info,
.preview > p {
  padding: 12px 18px;
  overflow-wrap: anywhere;
  user-select: text;
}
.info {
  border-bottom: 1px solid var(--border-color);
  font-size: 12px;
  max-height: 160px;
  overflow: auto;
}
.info span {
  float: right;
  font-size: 12px;
  color: var(--text-secondary);
  font-weight: 400;
}
.warning {
  color: var(--danger-color);
}
</style>
