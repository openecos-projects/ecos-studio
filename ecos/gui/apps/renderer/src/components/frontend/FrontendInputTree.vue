<script setup lang="ts">
import { computed, ref } from 'vue'
import type { FrontendInputs, FrontendInput } from '@ecos-studio/shared'
import { vRevealActiveFile } from './revealActiveFile'

const props = defineProps<{
  inputs: FrontendInputs
  active?: string
  compact?: boolean
}>()
defineEmits<{ select: [entry: FrontendInput] }>()
const query = ref('')
const labels = {
  missing: 'Missing inputs',
  source: 'Design sources',
  header: 'Headers',
  include: 'Include directories',
  filelist: 'Filelists',
  constraint: 'Constraints',
  library: 'Cell libraries',
  library_dir: 'Library directories',
  testbench: 'Testbench',
} satisfies Record<FrontendInput['role'], string>
const name = (path: string) => path.split('/').pop() || path
const groups = computed(() => {
  const term = query.value.toLowerCase().trim()
  return Object.entries(labels)
    .map(([role, label]) => ({
      role,
      label,
      entries: props.inputs.files
        .filter((f) => f.role === role)
        .map((file, index) => ({ file, index }))
        .filter(
          ({ file }) =>
            file.path.toLowerCase().includes(term) ||
            local(file.path).toLowerCase().includes(term),
        ),
    }))
    .filter((group) => group.entries.length)
})
function local(path: string) {
  const selection = props.inputs.selection
  if (selection?.revision && selection.links?.[path]) return selection.links[path]
  return path.startsWith(props.inputs.root + '/')
    ? path.slice(props.inputs.root.length + 1)
    : path
}
function selectable(file: FrontendInput) {
  return !props.compact || ['source', 'header'].includes(file.role)
}
</script>
<template>
  <section class="inputs" aria-label="Project inputs">
    <label class="filter"
      ><i class="ri-search-line" aria-hidden="true"></i>
      <input
        v-model="query"
        placeholder="Filter inputs"
        type="search"
        aria-label="Filter inputs"
      />
    </label>
    <div class="groups">
      <p v-if="!groups.length">{{ query ? 'No matching inputs' : 'No inputs' }}</p>
      <details
        v-for="group in groups"
        :key="group.role"
        :open="!!query || group.role === 'source' || group.role === 'missing'"
        :class="{ missing: group.role === 'missing' }"
      >
        <summary>
          {{ group.label }} <span>{{ group.entries.length }}</span>
        </summary>
        <button
          type="button"
          v-for="{ file, index } in group.entries"
          :key="index"
          v-reveal-active-file="file.path === active"
          :aria-current="file.path === active ? 'true' : undefined"
          :class="{ active: file.path === active }"
          :disabled="!selectable(file)"
          :title="[file.path, file.origin].filter(Boolean).join('\n')"
          @click="$emit('select', file)"
        >
          <small v-if="group.role === 'source'">{{
            String(index + 1).padStart(2, '0')
          }}</small>
          <i
            v-else
            :class="
              group.role === 'missing' ? 'ri-error-warning-line' : 'ri-file-list-line'
            "
            aria-hidden="true"
          ></i>
          <span
            ><strong>{{ name(local(file.path)) }}</strong
            ><small>{{ local(file.path) }}</small></span
          >
          <i
            v-if="file.path.startsWith('/') && !file.path.startsWith(inputs.root + '/')"
            class="ri-external-link-line"
            title="External reference"
          ></i>
        </button>
      </details>
      <template v-if="!query">
        <details
          v-for="option in [
            { label: 'Defines', items: inputs.defines },
            { label: 'Library extensions', items: inputs.extensions },
            { label: 'Unsupported options', items: inputs.unsupported },
          ].filter((item) => item.items.length)"
          :key="option.label"
        >
          <summary>
            {{ option.label }} <span>{{ option.items.length }}</span>
          </summary>
          <p v-for="(item, index) in option.items" :key="index">{{ item }}</p>
        </details>
      </template>
    </div>
  </section>
</template>
<style scoped>
.inputs {
  display: flex;
  flex-direction: column;
  min-height: 0;
  font-size: 12px;
  color: var(--text-primary);
}
.filter {
  display: flex;
  gap: 7px;
  align-items: center;
  margin: 10px;
  padding: 6px 9px;
  border: 1px solid var(--border-color);
  background: var(--bg-primary);
  border-radius: 5px;
  color: var(--text-secondary);
}
.filter:focus-within {
  border-color: var(--accent-color);
}
input {
  min-width: 0;
  flex: 1;
  outline: none;
  color: var(--text-primary);
}
.groups {
  overflow: auto;
  padding-bottom: 12px;
}
summary {
  cursor: pointer;
  padding: 7px 12px;
  font-weight: 600;
  user-select: none;
}
summary span {
  float: right;
  color: var(--text-secondary);
  font-weight: 400;
}
button {
  cursor: pointer;
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 14px 7px 22px;
  border-left: 2px solid transparent;
}
button:disabled {
  cursor: default;
}
summary:hover,
button:enabled:hover {
  background: var(--bg-tertiary);
}
button.active {
  background: var(--accent-soft);
  border-left-color: var(--accent-color);
}
button span {
  flex: 1;
  min-width: 0;
}
strong,
small {
  display: block;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
strong {
  font-weight: 500;
}
small,
i {
  font-size: 11px;
  color: var(--text-secondary);
}
small {
  direction: rtl;
  text-align: left;
  unicode-bidi: plaintext;
}
p {
  padding: 6px 16px;
  color: var(--text-secondary);
  overflow-wrap: anywhere;
}
.missing {
  color: var(--danger-color);
}
</style>
