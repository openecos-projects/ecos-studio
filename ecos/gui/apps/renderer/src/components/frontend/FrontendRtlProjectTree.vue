<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { FrontendRtlProject } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import FrontendFolderRow from './FrontendFolderRow.vue'
import FrontendFolderTree from './FrontendFolderTree.vue'
import FrontendRevisionPreview from './FrontendRevisionPreview.vue'
import { expandParents } from './revealActiveFile'

const props = defineProps<{
  root: string
  initial?: FrontendRtlProject
  active?: string
  generation: number
  blocked?: boolean
  history: boolean
}>()
const emit = defineEmits<{ preview: [path: string]; restored: [] }>()
const project = ref(props.initial)
const current = computed(() =>
  project.value?.workspaces.find((w) => w.root === props.root),
)
const pinned = computed(() => !!current.value?.revision)
const open = ref(true)
const expanded = ref(
  new Set(
    pinned.value ? [props.root, props.root + '/origin', props.root + '/origin/rtl'] : [],
  ),
)
const message = ref('')
const error = ref('')
const refreshError = ref('')
const refreshing = ref(false)
const committing = ref(false)
const preview = ref('')
const result = ref<{ id: string; message: string; failed?: boolean }>()
const canRestore = computed(
  () =>
    !!current.value &&
    !pinned.value &&
    !props.blocked &&
    !refreshing.value &&
    !committing.value &&
    !project.value?.error &&
    !refreshError.value,
)
async function transfer(id: string, restore: boolean) {
  if (committing.value || (restore && !canRestore.value)) return
  committing.value = true
  result.value = undefined
  let restored = false
  try {
    const api = getDesktopApi().workspace
    if (restore) {
      restored = await api.restoreFrontendRevision(props.root, id)
      if (restored)
        result.value = {
          id,
          message: 'RTL restored. A backup is saved in .ecos/backups/.',
        }
    } else {
      const folder = await api.exportFrontendRevision(props.root, id)
      if (folder) result.value = { id, message: 'Exported to ' + folder }
    }
  } catch (e) {
    result.value = { id, message: messageOf(e), failed: true }
  } finally {
    committing.value = false
  }
  if (restored) {
    emit('restored')
    await refresh()
  }
}
const canCommit = computed(
  () =>
    !pinned.value &&
    !refreshing.value &&
    !committing.value &&
    !props.blocked &&
    !project.value?.error &&
    !refreshError.value &&
    !!project.value?.changes.length &&
    !!message.value.trim(),
)
const messageOf = (e: unknown) => (e instanceof Error ? e.message : String(e))
const labels = { A: 'Added', M: 'Modified', D: 'Deleted' }
function toggle(path: string) {
  if (expanded.value.has(path)) expanded.value.delete(path)
  else expanded.value.add(path)
}
let request = 0
async function refresh() {
  if (!project.value || committing.value) return
  const id = ++request
  refreshing.value = true
  refreshError.value = error.value = ''
  try {
    const data = await getDesktopApi().workspace.frontendRtlProject(props.root)
    if (!data || data.root !== project.value.root)
      throw new Error('Reopen this workspace to refresh the project.')
    if (id === request) project.value = data
  } catch (e) {
    if (id === request) refreshError.value = messageOf(e)
  } finally {
    if (id === request) refreshing.value = false
  }
}
async function commit() {
  if (!canCommit.value || !project.value) return
  committing.value = true
  error.value = ''
  try {
    project.value = await getDesktopApi().workspace.commitFrontendRtl(
      props.root,
      message.value.trim(),
      project.value.history[0]?.id ?? '',
    )
    message.value = ''
  } catch (e) {
    error.value = messageOf(e)
  } finally {
    committing.value = false
  }
}
async function reveal(path: string) {
  error.value = ''
  try {
    await getDesktopApi().workspace.openFrontendArtifacts(props.root, path)
  } catch (e) {
    error.value = messageOf(e)
  }
}
watch(() => props.generation, refresh)
watch(
  () => props.active,
  (path) => {
    if (!path) return
    open.value = true
    if (pinned.value && path.startsWith(props.root + '/'))
      expandParents(expanded.value, props.root, path)
  },
  { immediate: true },
)
watch(
  () => props.history,
  (show) => {
    if (show) void refresh()
  },
)
onMounted(() => window.addEventListener('focus', refresh))
onBeforeUnmount(() => {
  request++
  window.removeEventListener('focus', refresh)
})
defineExpose({
  refresh,
  committing,
  changes: computed(() => project.value?.changes.length ?? 0),
})
</script>

<template>
  <slot v-if="!project" />
  <template v-else>
    <p v-if="error || refreshError || project.error" role="alert">
      {{ error || refreshError || project.error }}
    </p>
    <div v-show="!history">
      <FrontendFolderRow
        class="root"
        :open="open"
        :path="project.root"
        :label="project.name"
        @toggle="open = !open"
      />
      <div v-if="open" class="branch">
        <slot v-if="!pinned" />
        <FrontendFolderTree
          v-for="workspace in project.workspaces"
          :key="workspace.root + ':' + generation"
          :root="workspace.root"
          :folder="workspace.root"
          :access-root="root"
          :label="workspace.name"
          :expanded="expanded"
          :active="active"
          @toggle="toggle"
          @preview="$emit('preview', $event)"
          @reveal="reveal"
        >
          <template #badge>
            <i
              v-if="workspace.root === root"
              aria-label="Active workspace"
              title="Active workspace"
              class="ri-checkbox-circle-fill current"
            ></i>
            <small class="binding" :title="workspace.revision || 'Working tree'">
              <i v-if="workspace.revision" class="ri-lock-line" aria-hidden="true"></i>
              {{ workspace.revision.slice(0, 7) || 'Working tree' }}
            </small>
            <small v-if="workspace.status === 'outdated'" class="stale">Outdated</small>
            <small v-else-if="workspace.status === 'missing'" class="missing"
              >Missing</small
            >
          </template>
        </FrontendFolderTree>
      </div>
    </div>
    <div v-if="history" class="control">
      <h3>{{ pinned ? 'Pinned RTL' : 'Working tree' }}</h3>
      <p v-if="pinned">Read only · {{ current?.revision.slice(0, 12) }}</p>
      <form v-else @submit.prevent="commit">
        <p v-if="!project.changes.length">
          {{ refreshing ? 'Checking files…' : 'No changes' }}
        </p>
        <div v-else class="changes">
          <div
            v-for="change in project.changes"
            :key="change.path"
            :title="labels[change.status] + ' · ' + change.path"
          >
            <b :class="change.status">{{ change.status }}</b>
            {{ change.path }}
          </div>
        </div>
        <textarea
          v-model="message"
          required
          :disabled="committing"
          rows="3"
          placeholder="Commit message (required)"
          aria-label="Commit message"
        ></textarea>
        <p v-if="blocked">Save pending edits and wait for active runs to finish.</p>
        <button :disabled="!canCommit" type="submit">
          <i class="ri-git-commit-line" aria-hidden="true"></i>
          {{ committing ? 'Committing…' : 'Commit RTL version' }}
        </button>
      </form>
      <h3>History</h3>
      <p v-if="!project.history.length">No RTL commits yet.</p>
      <article v-for="item in project.history" :key="item.id">
        <div>
          <code :title="item.id">{{ item.id.slice(0, 7) }}</code>
          {{ item.message }}
        </div>
        <small>{{ item.author }} · {{ new Date(item.date).toLocaleString() }}</small>
        <nav aria-label="Revision actions">
          <button :disabled="committing" @click="preview = item.id">View files</button>
          <button :disabled="committing" @click="transfer(item.id, false)">
            Export…
          </button>
          <button
            v-if="!pinned"
            :disabled="!canRestore"
            title="Restore files to the working tree"
            @click="transfer(item.id, true)"
          >
            Restore…
          </button>
        </nav>
        <p v-if="result?.id === item.id" :role="result.failed ? 'alert' : 'status'">
          {{ result.message }}
        </p>
      </article>
      <FrontendRevisionPreview
        v-if="preview"
        :key="preview"
        :root="root"
        :revision="preview"
        @close="preview = ''"
      />
    </div>
  </template>
</template>
<style scoped>
.branch {
  container-type: inline-size;
  margin-left: 12px;
  padding-left: 3px;
  border-left: 1px solid var(--border-color);
}
small,
p {
  color: var(--text-secondary);
  font-weight: 400;
}
.binding {
  white-space: nowrap;
  max-width: 36%;
  overflow: hidden;
  text-overflow: ellipsis;
}
@container (max-width: 285px) {
  .binding:has(+ .stale) {
    display: none;
  }
}
.current,
code {
  color: var(--accent-color);
}
.stale,
.M {
  color: var(--warn-color);
}
[role='alert'],
.missing,
.D {
  color: var(--danger-color);
}
.A {
  color: var(--success-color);
}
p {
  padding: 6px;
  overflow-wrap: anywhere;
}
.control {
  padding: 2px 6px;
}
h3 {
  font-weight: 600;
  margin: 8px 0;
}
form {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  gap: 8px;
  margin-bottom: 18px;
}
.changes {
  overflow: auto;
  max-height: 160px;
}
.changes div {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  line-height: 22px;
}
.changes b,
code {
  margin-right: 6px;
}
textarea,
form button {
  border-radius: 5px;
  padding: 7px;
}
textarea {
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  resize: vertical;
  min-width: 0;
}
form button {
  background: var(--accent-solid);
  color: var(--accent-text);
  font-weight: 600;
  cursor: pointer;
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}
nav {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 6px;
}
nav button {
  cursor: pointer;
  background: var(--bg-primary);
  border: 1px solid var(--border-color);
  border-radius: 4px;
  padding: 3px 6px;
  font-size: 11px;
}
nav button:hover:enabled {
  background: var(--accent-soft);
  color: var(--accent-color);
}
article {
  border-top: 1px solid var(--border-color);
  padding: 8px 2px;
  overflow-wrap: anywhere;
}
article div {
  white-space: pre-wrap;
  margin-bottom: 3px;
}
</style>
