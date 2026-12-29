<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { FrontendDiskEntry, FrontendInput } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

import FrontendFolderRow from './FrontendFolderRow.vue'
import { vRevealActiveFile } from './revealActiveFile'

const props = defineProps<{
  root: string
  folder: string
  expanded: Set<string>
  label?: string
  accessRoot?: string
  sources?: {
    selected: Map<string, number>
    files: Map<string, FrontendInput>
    extra: FrontendDiskEntry[]
    missing: Set<string>
    editable: boolean
  }
  active?: string
}>()
const emit = defineEmits<{
  preview: [path: string]
  select: [file: FrontendInput]
  add: [path: string]
  toggle: [folder: string]
  reveal: [folder: string]
}>()
defineSlots<{
  actions?(props: { path: string; index: number }): unknown
  badge?(): unknown
}>()
const isRoot = computed(() => props.folder === props.root)
const open = computed(() => props.expanded.has(props.folder))
const entries = ref<FrontendDiskEntry[]>()
const error = ref('')
const target = (item: FrontendDiskEntry) => item.target ?? item.path
const children = computed(() => {
  const disk = entries.value ?? []
  if (!isRoot.value || !props.sources?.extra.length) return disk
  const present = new Set(disk.map(target))
  return [...disk, ...props.sources.extra.filter((item) => !present.has(target(item)))]
})
function action(item: FrontendDiskEntry) {
  const sources = props.sources
  if (!sources) return 'Preview'
  if (
    sources.editable &&
    !sources.selected.has(target(item)) &&
    /\.s?vh?$/i.test(item.name)
  )
    return 'Add'
  if (sources.missing.has(target(item))) return 'Missing'
  if (sources.files.has(target(item))) return 'Open'
  return sources.selected.has(target(item)) ? 'Pending' : 'Unavailable'
}
function activate(item: FrontendDiskEntry) {
  if (action(item) === 'Add') return emit('add', target(item))
  if (!props.sources) return emit('preview', item.path)
  const file = props.sources.files.get(target(item))
  if (file) emit('select', file)
}
watch(
  open,
  async (expanded, _, onCleanup) => {
    if (!expanded) return
    let current = true
    onCleanup(() => {
      current = false
    })
    error.value = ''
    entries.value = undefined
    try {
      const api = getDesktopApi().workspace
      const root = props.accessRoot ?? props.root
      const result = props.sources
        ? await api.listFrontendDirectory(root, props.folder)
        : await api.listFrontendArtifacts(root, props.folder)
      if (current) entries.value = result
    } catch (e) {
      if (current) error.value = e instanceof Error ? e.message : String(e)
    }
  },
  { immediate: true },
)
</script>
<template>
  <FrontendFolderRow
    :class="{ root: isRoot }"
    :data-folder-kind="isRoot && label ? (sources ? 'sources' : 'workspace') : undefined"
    :path="folder"
    :label="(isRoot && label) || folder.split('/').pop() || folder"
    :open="open"
    :reveal="!isRoot || !!label"
    @toggle="emit('toggle', folder)"
    @reveal="emit('reveal', folder)"
    ><slot v-if="isRoot" name="badge"
  /></FrontendFolderRow>
  <div v-if="open" class="branch">
    <p v-if="error" role="alert">{{ error }}</p>
    <p v-else-if="!entries">Reading folder…</p>
    <p v-else-if="!children.length">Empty folder</p>
    <template v-for="item in children" :key="item.path">
      <FrontendFolderTree
        v-if="item.directory"
        v-bind="props"
        :folder="item.path"
        @preview="emit('preview', $event)"
        @select="emit('select', $event)"
        @add="emit('add', $event)"
        @toggle="emit('toggle', $event)"
        @reveal="emit('reveal', $event)"
      >
        <template #actions="row"><slot name="actions" v-bind="row" /></template>
      </FrontendFolderTree>
      <div
        v-else
        class="file"
        :class="{
          active: active === target(item),
          missing: sources?.missing.has(target(item)),
        }"
      >
        <button
          class="disk"
          v-reveal-active-file="active === target(item)"
          :aria-current="active === target(item) ? 'true' : undefined"
          :aria-label="action(item) + ' ' + item.name"
          :title="(action(item) === 'Add' ? 'Add to design · ' : '') + target(item)"
          :disabled="!!sources && action(item) !== 'Add' && action(item) !== 'Open'"
          @click="activate(item)"
        >
          <i
            aria-hidden="true"
            :class="
              sources?.missing.has(target(item))
                ? 'ri-error-warning-line'
                : 'ri-file-code-line'
            "
          ></i>
          <span>{{ item.name }}</span>
          <small v-if="action(item) === 'Pending'">Pending</small>
          <i
            v-else-if="action(item) === 'Add'"
            class="ri-add-line"
            aria-hidden="true"
          ></i>
        </button>
        <div v-if="sources?.selected.has(target(item))" class="tools">
          <slot
            name="actions"
            :path="target(item)"
            :index="sources.selected.get(target(item))!"
          />
        </div>
      </div>
    </template>
  </div>
</template>
<style scoped>
.branch {
  margin-left: 12px;
  padding-left: 3px;
  border-left: 1px solid var(--border-color);
}
.file,
.tools,
button {
  display: flex;
  align-items: center;
  min-width: 0;
}
.file {
  border-radius: 4px;
}
button {
  flex: 1;
  text-align: left;
  gap: 6px;
  padding: 5px 6px;
  cursor: pointer;
  line-height: 19px;
}
span {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
i {
  font-size: 14px;
  color: var(--text-secondary);
}
.disk {
  padding-left: 26px;
}
button:disabled,
p {
  cursor: default;
  color: var(--text-secondary);
}
.file:hover {
  background: var(--bg-tertiary);
}
.file.active {
  background: var(--accent-soft);
  color: var(--accent-color);
}
.tools {
  flex: none;
  opacity: 0;
}
.tools:empty {
  display: none;
}
.file:hover .tools,
.file:focus-within .tools,
.missing .tools {
  opacity: 1;
}
p {
  padding: 4px 12px;
  overflow-wrap: anywhere;
}
.missing .disk,
.missing i,
[role='alert'] {
  color: var(--danger-color);
}
</style>
