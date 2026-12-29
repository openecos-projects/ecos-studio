<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from '@/i18n'
import type { RtlDocument, RtlLocation } from './rtlTypes'

const props = defineProps<{
  mode: 'definition' | 'references'
  locations: RtlLocation[]
  documents: readonly RtlDocument[]
}>()
const emit = defineEmits<{ navigate: [target: RtlLocation]; close: [] }>()
const { t } = useI18n()
const title = computed(() =>
  props.mode === 'definition' ? t('rtlPeekDefinitions') : t('rtlPeekReferences'),
)
const panel = ref<HTMLElement>()
const results = ref<HTMLElement>()
const preview = ref<HTMLElement>()
const selected = ref(0)
const current = computed(() => props.locations[selected.value])

// Split only documents represented in this query, once per file, never per match.
const lines = computed(() => {
  const paths = new Set(props.locations.map(({ path }) => path))
  const sources = new Map<string, string[]>()
  for (const doc of props.documents) {
    if (paths.has(doc.path)) sources.set(doc.path, doc.text.split(/\r\n?|\n/))
  }
  return sources
})

const entries = computed(() =>
  props.locations.map(({ path, line, column }) => {
    const text = lines.value.get(path)?.[line - 1]
    const start = Math.max(0, column - 45)
    return {
      file: path.split(/[\\/]/).pop(),
      position: line + ':' + column,
      excerpt:
        text === undefined
          ? ''
          : (start ? '…' : '') + text.slice(start, start + 120).trim(),
    }
  }),
)

const context = computed(() => {
  const item = current.value
  if (!item) return []
  const source = lines.value.get(item.path)
  if (!source || source[item.line - 1] === undefined) return []
  const first = Math.max(0, item.line - 9)
  return source.slice(first, item.line + 8).map((text, index) => {
    const number = first + index + 1
    const active = number === item.line
    return {
      number,
      active,
      before: active ? text.slice(0, item.column - 1) : text,
      match: active ? text.slice(item.column - 1, item.endColumn - 1) : '',
      after: active ? text.slice(item.endColumn - 1) : '',
    }
  })
})

async function select(index: number) {
  selected.value = Math.max(0, Math.min(index, props.locations.length - 1))
  await nextTick()
  const row = results.value?.querySelector<HTMLElement>('[aria-selected="true"]')
  ;(row ?? panel.value)?.focus({ preventScroll: true })
  row?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}
watch([() => props.locations, () => props.mode], () => select(0), { immediate: true })
watch(
  context,
  async () => {
    await nextTick()
    preview.value
      ?.querySelector('mark')
      ?.scrollIntoView?.({ block: 'center', inline: 'nearest' })
  },
  { immediate: true },
)
function open() {
  if (current.value) emit('navigate', current.value)
}
</script>

<template>
  <section
    ref="panel"
    class="rtl-peek"
    data-user-content
    :aria-label="title"
    tabindex="-1"
    @keydown.esc.stop.prevent="emit('close')"
  >
    <header>
      <i
        :class="mode === 'definition' ? 'ri-code-s-slash-line' : 'ri-links-line'"
        aria-hidden="true"
      />
      <strong>{{ title }}</strong>
      <span class="count">{{ locations.length }}</span>
      <span v-if="current" class="path" dir="rtl" :title="current.path">
        <bdi dir="ltr">{{ current.path }}</bdi>
      </span>
      <button
        v-if="current"
        type="button"
        :aria-label="t('rtlPeekOpen')"
        :title="t('rtlPeekOpen') + ' (Enter)'"
        @click="open"
      >
        <i class="ri-external-link-line" aria-hidden="true" />
      </button>
      <button
        type="button"
        :aria-label="t('close')"
        :title="t('close') + ' (Esc)'"
        @click="emit('close')"
      >
        <i class="ri-close-line" aria-hidden="true" />
      </button>
    </header>
    <div v-if="current" class="body">
      <div ref="preview" class="preview">
        <div v-if="context.length" class="code">
          <div
            v-for="row in context"
            :key="row.number"
            class="line"
            :class="{ active: row.active }"
          >
            <span class="gutter" aria-hidden="true">{{ row.number }}</span>
            <code
              >{{ row.before }}<mark v-if="row.active">{{ row.match }}</mark
              >{{ row.after }}</code
            >
          </div>
        </div>
        <p v-else role="status">{{ t('rtlPeekUnavailable') }}</p>
      </div>
      <div
        ref="results"
        class="results"
        role="listbox"
        :aria-label="title"
        @keydown.up.stop.prevent="select(selected - 1)"
        @keydown.down.stop.prevent="select(selected + 1)"
        @keydown.home.stop.prevent="select(0)"
        @keydown.end.stop.prevent="select(locations.length - 1)"
        @keydown.enter.stop.prevent="open"
      >
        <button
          type="button"
          role="option"
          v-for="(entry, index) in entries"
          :key="index"
          :aria-selected="selected === index"
          :tabindex="selected === index ? 0 : -1"
          :title="locations[index].path + ':' + entry.position"
          @click="select(index)"
          @dblclick="emit('navigate', locations[index])"
        >
          <i class="ri-file-code-line" aria-hidden="true" />
          <span class="file">{{ entry.file }}</span>
          <span class="position">{{ entry.position }}</span>
          <code>{{ entry.excerpt }}</code>
        </button>
      </div>
    </div>
    <p v-else role="status">{{ t('rtlPeekEmpty') }}</p>
  </section>
</template>

<style scoped>
.rtl-peek {
  position: absolute;
  inset: auto 0 0;
  z-index: 5;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  height: clamp(132px, 45%, 310px);
  color: var(--text-primary);
  background: var(--bg-secondary);
  border-top: 2px solid var(--accent-color);
  box-shadow: var(--shadow-popover);
  font-size: 12px;
  container-type: inline-size;
}
header {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 7px 4px 12px;
  border-bottom: 1px solid var(--border-color);
  background: var(--accent-soft);
}
header > i,
.count,
.active .gutter,
[aria-selected='true'] i {
  color: var(--accent-ink);
}
header i {
  font-size: 15px;
}
.count {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
}
.path,
.file,
.results code {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.path {
  flex: 1;
  text-align: left;
  padding-inline: 6px;
}
.path,
.gutter,
.position,
.results code,
p {
  color: var(--text-secondary);
}
button {
  cursor: pointer;
}
header button {
  display: grid;
  place-items: center;
  flex: none;
  width: 24px;
  height: 24px;
  border-radius: 4px;
}
header button:last-child {
  margin-left: auto;
}
button:hover {
  background: var(--bg-tertiary);
}
button:focus-visible {
  outline: 1px solid var(--accent-color);
  outline-offset: -1px;
}
.body {
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(190px, 36%, 360px);
  grid-template-rows: minmax(0, 1fr);
}
.preview,
.results {
  overflow: auto;
  overscroll-behavior: contain;
}
.preview,
.gutter {
  background: var(--bg-primary);
}
.code {
  width: max-content;
  min-width: 100%;
  padding-block: 5px;
}
.line {
  display: flex;
  white-space: pre;
  padding-right: 10px;
  tab-size: 4;
  font: 12px/21px var(--font-mono);
}
.gutter {
  position: sticky;
  left: 0;
  min-width: 5ch;
  text-align: right;
  padding: 0 12px 0 6px;
  margin-right: 6px;
  user-select: none;
}
.active,
.active .gutter,
[aria-selected='true'] {
  background: var(--accent-soft);
}
mark {
  color: inherit;
  background: color-mix(in srgb, var(--accent-color) 23%, transparent);
  border-bottom: 1px solid var(--accent-color);
  scroll-margin-inline: 7ch;
}
.results {
  border-left: 1px solid var(--border-color);
}
.results button {
  width: 100%;
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 2px 6px;
  padding: 5px 9px;
  text-align: left;
}
.results [aria-selected='true'] {
  box-shadow: inset 2px 0 var(--accent-color);
}
.results code {
  grid-column: 2 / -1;
}
.position,
.results code {
  font: 11px/16px var(--font-mono);
}
p {
  margin: auto;
  padding: 12px;
  text-align: center;
}
@container (max-width: 470px) {
  .body {
    grid-template-columns: minmax(0, 1fr) 40%;
  }
  .results button {
    grid-template-columns: minmax(0, 1fr);
    gap: 0;
  }
  .results i,
  .results code {
    display: none;
  }
}
</style>
