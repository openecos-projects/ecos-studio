<script setup lang="ts">
import { computed, ref, getCurrentInstance, watch } from 'vue'
import { expandParents } from './revealActiveFile'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import FrontendFolderTree from './FrontendFolderTree.vue'
import FrontendRtlProjectTree from './FrontendRtlProjectTree.vue'
import {
  frontendSourceFolder,
  type FrontendInputs,
  type FrontendDiskEntry,
  type FrontendInput,
} from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

const props = defineProps<{
  inputs: FrontendInputs
  blocked?: boolean
  active?: string
  compact?: boolean
}>()
const emit = defineEmits<{
  restored: []
  preview: [path: string]
  select: [file: FrontendInput]
  saved: [inputs: FrontendInputs]
}>()
const { root: accessRoot, selection, project } = props.inputs
const root = props.inputs.sourceRoot ?? accessRoot
const pinned = !!project?.workspaces.find((workspace) => workspace.root === accessRoot)
  ?.revision
const history = ref(false)
const tree = ref<InstanceType<typeof FrontendRtlProjectTree>>()
const original =
  selection?.paths ??
  props.inputs.files
    .filter((f) => ['source', 'header'].includes(f.role))
    .map((f) => f.path)
const missing = new Set(
  props.inputs.files.filter((f) => f.role === 'missing').map((f) => f.path),
)
const links = selection?.revision ? (selection.links ?? {}) : {}
const repairs = selection?.revision ? (selection.missingLinks ?? []) : []
const paths = ref([...original])
const create = ref<Record<string, string>>({})
const busy = ref(false)
const error = ref('')
const folderError = ref('')
const creating = ref(false)
const filename = ref('')
const content = ref('')
const originalPaths = new Set(original)
const selected = computed(() => new Map(paths.value.map((path, index) => [path, index])))
const removed = computed(() => original.filter((p) => !selected.value.has(p)))
const additions = computed(() => paths.value.filter((p) => !originalPaths.has(p)))
const hasSource = computed(() => paths.value.some((p) => /\.s?v$/i.test(p)))
const editable = computed(
  () =>
    !!selection?.revision &&
    !pinned &&
    !props.blocked &&
    !busy.value &&
    !creating.value &&
    !tree.value?.committing,
)
const rtl = /\.s?vh?$/i
const short = (p: string) => (p.startsWith(root + '/') ? p.slice(root.length + 1) : p)
const name = (p: string) => p.split('/').pop()!
const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
const expanded = ref(new Set([root, root + '/rtl', root + '/include']))
// Keep unsaved and missing inputs actionable even without a directory entry.
const extra = computed<FrontendDiskEntry[]>(() =>
  paths.value
    .filter((path) => {
      const link = links[path]
      if (link) return repairs.includes(link)
      if (!path.startsWith(root + '/')) return true
      return (
        missing.has(path) ||
        (name(path) in create.value &&
          short(path) === frontendSourceFolder(name(path)) + '/' + name(path))
      )
    })
    .map((path) => ({ path, name: name(links[path] || path), directory: false })),
)
const generation = ref(0)
const files = computed(
  () =>
    new Map(
      props.inputs.files
        .filter((f) => !props.compact || ['source', 'header'].includes(f.role))
        .map((f) => [f.path, f]),
    ),
)
watch(
  () => props.active,
  (path) => {
    if (!path || pinned || !files.value.has(path)) return
    const link = links[path]
    expandParents(expanded.value, root, link ? root + '/' + link : path)
  },
  { immediate: true },
)
const pending = computed(
  () =>
    creating.value ||
    paths.value.length !== original.length ||
    paths.value.some((p, i) => p !== original[i]),
)
const changed = computed(() => repairs.length > 0 || pending.value)
function refreshFolders() {
  folderError.value = ''
  generation.value++
}
function toggle(dir: string) {
  if (expanded.value.has(dir)) expanded.value.delete(dir)
  else expanded.value.add(dir)
}
function reset() {
  paths.value = [...original]
  create.value = {}
  toggleNewFile(false)
}
function canLeave() {
  return (
    !busy.value &&
    !tree.value?.committing &&
    (!pending.value || window.confirm('Discard unsaved changes to the design inputs?'))
  )
}
defineExpose({ canLeave, pending, refreshProject: () => tree.value?.refresh() })
if (getCurrentInstance()?.proxy?.$router) {
  onBeforeRouteLeave(canLeave)
  onBeforeRouteUpdate((to, from) => to.path === from.path || canLeave())
}
async function openFolder(dir?: string) {
  folderError.value = ''
  try {
    const api = getDesktopApi().workspace
    if (!dir && project) await api.openFrontendArtifacts(accessRoot, project.root)
    else await api.openFrontendDirectory(accessRoot, dir ?? root)
  } catch (e) {
    folderError.value = message(e)
  }
}
function add(files: string[]) {
  error.value = ''
  for (const p of files) {
    if (!rtl.test(p)) error.value = 'Choose .v, .sv, .vh or .svh files.'
    else if (paths.value.includes(p)) error.value = name(p) + ' is already selected.'
    else paths.value.push(p)
  }
}
async function pick(index?: number) {
  busy.value = true
  try {
    const files = await getDesktopApi().workspace.pickFrontendSources(accessRoot)
    if (!files.length) return
    if (index === undefined) return add(files)
    const [file] = files
    if (files.length !== 1 || !rtl.test(file) || paths.value.includes(file)) {
      error.value = 'Choose one replacement RTL file that is not already selected.'
      return
    }
    error.value = ''
    paths.value[index] = file
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
function toggleNewFile(open: boolean) {
  creating.value = open
  error.value = ''
  filename.value = content.value = ''
}
function stage() {
  if (props.blocked || busy.value) return
  const file = filename.value.trim()
  if (!/^[a-z0-9_][a-z0-9_ .-]*\.s?vh?$/i.test(file)) {
    error.value = 'Use a filename such as counter.sv or defs.svh, without a directory.'
    return
  }
  const path = root + '/' + frontendSourceFolder(file) + '/' + file
  if (original.includes(path) || paths.value.includes(path)) {
    error.value = 'This file is already in the project.'
    return
  }
  create.value[file] = content.value
  add([path])
  creating.value = false
  filename.value = content.value = ''
}
function remove(index: number) {
  const [path] = paths.value.splice(index, 1)
  if (short(path) === frontendSourceFolder(name(path)) + '/' + name(path))
    delete create.value[name(path)]
  error.value = ''
}
function move(index: number, offset: number) {
  const [path] = paths.value.splice(index, 1)
  paths.value.splice(index + offset, 0, path)
  error.value = ''
}
async function save() {
  if (!editable.value || !changed.value || !selection?.revision || !hasSource.value)
    return
  error.value = ''
  busy.value = true
  try {
    const result = await getDesktopApi().workspace.saveFrontendSources({
      root: accessRoot,
      revision: selection.revision,
      paths: [...paths.value],
      create: { ...create.value },
    })
    emit('saved', result)
  } catch (e) {
    error.value = message(e)
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <div class="manager" aria-label="Project files" :data-dirty="pending">
    <header>
      <button
        v-if="selection?.revision && !pinned && !history"
        :disabled="!editable"
        @click="toggleNewFile(true)"
      >
        <i aria-hidden="true" class="ri-file-add-line"></i>New file
      </button>
      <button
        v-if="selection?.revision && !pinned && !history"
        :disabled="!editable"
        @click="pick()"
        title="Link external RTL files or add local files"
      >
        <i aria-hidden="true" class="ri-folder-add-line"></i>Add files…
      </button>
      <button
        v-if="project"
        class="icon history"
        :aria-pressed="history"
        aria-label="Source control"
        :title="history ? 'Back to files' : 'Source control'"
        :disabled="creating || busy || tree?.committing"
        @click="history = !history"
      >
        <i
          aria-hidden="true"
          :class="history ? 'ri-arrow-left-line' : 'ri-git-branch-line'"
        ></i>
        <span v-if="!history && tree?.changes">{{ tree.changes }}</span>
      </button>
      <strong v-if="history">Source control</strong>
      <span class="grow"></span>
      <button
        class="icon"
        aria-label="Refresh folder"
        title="Refresh folders"
        @click="refreshFolders"
      >
        <i class="ri-refresh-line" aria-hidden="true"></i>
      </button>
      <button
        class="icon"
        aria-label="Open folder"
        title="Open project in file manager"
        @click="openFolder()"
      >
        <i class="ri-folder-open-line" aria-hidden="true"></i>
      </button>
    </header>
    <section v-show="!creating" class="folders">
      <div class="scroll">
        <p v-if="folderError" role="alert">{{ folderError }}</p>
        <FrontendRtlProjectTree
          ref="tree"
          :root="accessRoot"
          :initial="project"
          @restored="emit('restored')"
          :active="active"
          :generation="generation"
          :blocked="blocked || busy || changed"
          :history="history"
          @preview="emit('preview', $event)"
        >
          <FrontendFolderTree
            :key="generation"
            :access-root="accessRoot"
            :label="project ? 'Sources' : undefined"
            :root="root"
            :folder="root"
            :expanded="expanded"
            :sources="{ selected, files, editable, extra, missing }"
            :active="active"
            @toggle="toggle"
            @select="emit('select', $event)"
            @add="add([$event])"
            @reveal="openFolder"
          >
            <template #actions="{ path, index }">
              <template v-if="selection?.revision">
                <button
                  v-if="missing.has(path) && selection?.revision"
                  :disabled="!editable"
                  :aria-label="'Locate ' + name(path)"
                  title="Locate missing file"
                  @click="pick(index)"
                >
                  Locate…
                </button>

                <button
                  class="icon"
                  :aria-label="'Move ' + name(path) + ' up'"
                  :title="
                    'Move up in compile order · ' + (index + 1) + ' of ' + paths.length
                  "
                  :disabled="!editable || !index"
                  @click="move(index, -1)"
                >
                  <i aria-hidden="true" class="ri-arrow-up-line"></i>
                </button>
                <button
                  class="icon"
                  :aria-label="'Move ' + name(path) + ' down'"
                  :title="
                    'Move down in compile order · ' + (index + 1) + ' of ' + paths.length
                  "
                  :disabled="!editable || index === paths.length - 1"
                  @click="move(index, 1)"
                >
                  <i aria-hidden="true" class="ri-arrow-down-line"></i>
                </button>
                <button
                  class="icon remove"
                  :aria-label="'Remove ' + name(path)"
                  :title="
                    links[path]
                      ? 'Archive and remove link'
                      : additions.includes(path)
                        ? 'Undo addition'
                        : 'Remove reference only'
                  "
                  :disabled="!editable"
                  @click="remove(index)"
                >
                  <i aria-hidden="true" class="ri-subtract-line"></i>
                </button>
              </template>
            </template>
          </FrontendFolderTree>
        </FrontendRtlProjectTree>
      </div>
    </section>
    <section v-if="creating" class="new">
      <h3>New RTL file</h3>
      <label
        >Filename in {{ frontendSourceFolder(filename) }}/<input
          v-model="filename"
          placeholder="counter.sv"
          @keydown.enter.prevent="stage"
      /></label>
      <label class="code"
        >Initial contents (optional)<textarea
          v-model="content"
          spellcheck="false"
          placeholder="Enter Verilog or SystemVerilog"
        ></textarea>
      </label>
      <div class="actions">
        <button @click="toggleNewFile(false)">Discard</button>
        <button class="primary" :disabled="blocked || busy" @click="stage">
          Add to list
        </button>
      </div>
    </section>
    <div
      v-if="error || blocked || (!hasSource && selection?.revision && !creating)"
      role="alert"
    >
      {{
        error ||
        (blocked
          ? 'Save source edits and wait for active runs to finish.'
          : 'Keep at least one .v or .sv source containing the top module.')
      }}
    </div>

    <footer v-if="!selection?.revision && !pinned">
      {{ selection?.reason || 'Read only. Update ECC-FE to manage inputs.' }}
    </footer>
    <footer v-else-if="!creating && !pinned && !history" v-show="changed">
      <p v-for="path in removed" :key="path" class="removed" :title="path">
        {{
          links[path] && !missing.has(path) ? 'Archive and unlink' : 'Remove reference'
        }}
        · {{ links[path] || short(path) }}
      </p>

      <p v-if="changed" role="status">
        {{
          repairs.length
            ? 'Restore missing links'
            : additions.length || removed.length
              ? '+' + additions.length + ' added · −' + removed.length + ' removed'
              : 'Order changed'
        }}
      </p>
      <p v-if="removed.length">
        Removed links are archived when available. Original files stay on disk.
      </p>
      <p v-else-if="additions.some((p) => !p.startsWith(root + '/'))">
        External files will be linked.
      </p>
      <div class="actions">
        <button :disabled="busy || !pending" @click="reset">Discard</button>
        <button
          class="primary"
          :disabled="!editable || !changed || !hasSource"
          @click="save"
        >
          {{ busy ? 'Working…' : 'Save changes' }}
        </button>
      </div>
    </footer>
  </div>
</template>
<style scoped>
.manager,
section,
.new label {
  display: flex;
  flex-direction: column;
  min-height: 0;
  min-width: 0;
}
.manager,
section,
.code,
textarea,
.grow,
.scroll {
  flex: 1;
  min-width: 0;
}
.manager {
  font-size: 12px;
  color: var(--text-primary);
}
header,
.actions,
button,
h3 {
  display: flex;
  align-items: center;
  gap: 5px;
}
header,
footer {
  padding: 9px;
  flex-wrap: wrap;
}
header {
  gap: 3px;
  padding-inline: 6px;
}
header button:not(.icon) {
  gap: 3px;
  padding-inline: 5px;
  white-space: nowrap;
}
footer {
  color: var(--text-secondary);
  border-top: 1px solid var(--border-color);
  overflow: auto;
  max-height: 38%;
}
footer p {
  margin-bottom: 6px;
}
.actions {
  justify-content: flex-end;
  gap: 8px;
}
footer .actions button {
  flex: 1;
}
button {
  cursor: pointer;
  justify-content: center;
}
button,
input,
textarea {
  color: var(--text-primary);
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-primary);
  padding: 5px 8px;
}
button:disabled {
  cursor: default;
  opacity: 0.48;
}
button:hover:enabled {
  background: var(--accent-soft);
  color: var(--accent-color);
}
button.primary {
  background: var(--accent-solid);
  color: var(--accent-text);
  border-color: transparent;
}
.icon {
  background: transparent;
  border: 0;
  padding: 0;
}
.icon {
  width: 24px;
  height: 26px;
  flex-shrink: 0;
}
i {
  font-size: 15px;
}
.history {
  position: relative;
}
.history span {
  position: absolute;
  top: -5px;
  right: -4px;
  border-radius: 10px;
  background: var(--accent-solid);
  color: var(--accent-text);
  min-width: 13px;
  font-size: 10px;
  line-height: 13px;
}
h3 {
  font-weight: 600;
  padding: 6px 12px;
  min-width: 0;
}
.folders {
  background: var(--bg-secondary);
  border-top: 1px solid var(--border-color);
}
.scroll {
  overflow: auto;
  padding: 6px;
}
[role='alert'],
.removed,
.remove:hover:enabled {
  color: var(--danger-color);
}
[role='alert'],
.removed {
  padding: 6px 10px;
  max-height: 88px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.new {
  overflow: auto;
  padding: 8px 12px 12px;
  gap: 12px;
}
.new h3 {
  padding: 0;
}
.new label {
  gap: 6px;
  min-height: fit-content;
}
.new label.code {
  min-height: 96px;
}
textarea {
  resize: none;
  font-family: monospace;
}
input:focus,
textarea:focus {
  outline: 1px solid var(--accent-color);
}
</style>
