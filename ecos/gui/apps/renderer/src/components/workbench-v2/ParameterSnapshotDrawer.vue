<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorkspaceIterationSnapshot } from '@ecos-studio/shared'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{
  snapshots: WorkspaceIterationSnapshot[]
  disabled?: boolean
}>()
const emit = defineEmits<{
  apply: [snapshot: WorkspaceIterationSnapshot]
  fork: [snapshot: WorkspaceIterationSnapshot]
}>()

const { label, w } = useWorkbenchI18n()
const trigger = ref<HTMLButtonElement>()
const dialog = ref<HTMLDialogElement>()
const open = ref(false)
const previewLimit = 4
const history = computed(() =>
  [...props.snapshots].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)),
)
const formatter = computed(
  () =>
    new Intl.DateTimeFormat(label('en', 'zh-CN'), {
      dateStyle: 'medium',
      timeStyle: 'short',
    }),
)
function timestamp(value: string) {
  const time = Date.parse(value)
  return Number.isFinite(time) ? formatter.value.format(time) : value
}
function sourceLabel(source: WorkspaceIterationSnapshot['source']) {
  if (source === 'recipe') return label('PPA recipe', '优化方案')
  if (source === 'restore') return label('Snapshot restore', '恢复快照')
  return source === 'manual'
    ? label('Manual save', '手动保存')
    : label('Snapshot', '快照')
}
function close() {
  dialog.value?.close()
  open.value = false
  trigger.value?.focus()
}
function select(action: 'apply' | 'fork', snapshot: WorkspaceIterationSnapshot) {
  close()
  if (action === 'apply') emit('apply', snapshot)
  else emit('fork', snapshot)
}

watch(dialog, (element) => element?.showModal(), { flush: 'post' })
watch(
  () => props.disabled || !props.snapshots.length,
  (unavailable) => {
    if (unavailable && open.value) close()
  },
)
</script>

<template>
  <button
    ref="trigger"
    type="button"
    class="wb-button wb-row snapshot-trigger"
    aria-haspopup="dialog"
    :aria-expanded="open"
    :disabled="disabled || !snapshots.length"
    @click="open = true"
  >
    <i class="ri-history-line" aria-hidden="true" />
    {{ label('Snapshots', '参数快照') }}
    <span class="wb-pill tabular-nums">{{ snapshots.length }}</span>
  </button>
  <dialog
    v-if="open"
    ref="dialog"
    class="snapshot-overlay"
    :aria-label="label('Parameter Snapshots', '本地参数快照')"
    @click.self="close"
    @cancel.prevent="close"
    @keydown.esc.stop.prevent="close"
  >
    <section class="snapshot-drawer surface-popover">
      <header class="wb-stack wb-divider">
        <div class="wb-row">
          <h3>{{ label('Parameter Snapshots', '本地参数快照') }}</h3>
          <span class="wb-pill">{{ snapshots.length }}</span>
          <button class="wb-button" type="button" :aria-label="w('close')" @click="close">
            <i class="ri-close-line" aria-hidden="true" />
          </button>
        </div>
        <p class="wb-muted">
          {{
            label(
              'Snapshots record parameter sets saved in this workspace.',
              '快照记录当前工作区中已保存的参数集。',
            )
          }}
        </p>
      </header>
      <ol class="timeline wb-stack">
        <li v-for="(item, index) in history" :key="item.id" class="wb-card wb-stack">
          <div class="wb-row">
            <span class="wb-pill revision font-mono-tech"
              >#{{ history.length - index }}</span
            >
            <span class="wb-pill">{{ sourceLabel(item.source) }}</span>
            <time class="wb-muted tabular-nums" :datetime="item.createdAt">{{
              timestamp(item.createdAt)
            }}</time>
          </div>
          <strong v-if="item.label">{{ item.label }}</strong>
          <div class="wb-row">
            <code
              v-for="(set, i) in item.sets.slice(0, previewLimit)"
              :key="i"
              :title="set"
              >{{ set }}</code
            >
          </div>
          <details v-if="item.sets.length > previewLimit">
            <summary>
              {{
                label(
                  `Show all ${item.sets.length} changes`,
                  `查看全部 ${item.sets.length} 项变更`,
                )
              }}
            </summary>
            <pre class="wb-log font-mono-tech">{{ item.sets.join('\n') }}</pre>
          </details>
          <div class="wb-row actions">
            <button
              class="wb-button wb-primary"
              type="button"
              @click="select('apply', item)"
            >
              <i class="ri-arrow-go-back-line" aria-hidden="true" />
              {{ label('Apply', '应用回滚') }}
            </button>
            <button class="wb-button" type="button" @click="select('fork', item)">
              <i class="ri-git-branch-line" aria-hidden="true" /> {{ w('fork') }}
            </button>
          </div>
        </li>
      </ol>
    </section>
  </dialog>
</template>

<style scoped>
.snapshot-trigger {
  margin-inline-start: auto;
  flex-wrap: nowrap;
}
.snapshot-trigger .wb-pill,
.revision {
  padding: 0 6px;
  color: var(--accent-ink);
  background: var(--accent-soft);
}
.snapshot-overlay {
  position: fixed;
  inset: 0;
  margin: 0;
  padding: 0;
  border: 0;
  width: 100%;
  height: 100%;
  max-width: none;
  max-height: none;
  background: transparent;
}
.snapshot-overlay::backdrop {
  background: color-mix(in srgb, var(--bg-void) 45%, transparent);
}
.snapshot-drawer {
  display: flex;
  flex-direction: column;
  margin-inline-start: auto;
  width: min(460px, 100%);
  height: 100%;
  border-radius: 10px 0 0 10px;
  font-size: 12px;
}
header {
  padding: 16px 20px;
  gap: 5px;
}
h3 {
  font-size: 16px;
  font-weight: 650;
}
header button,
time {
  margin-inline-start: auto;
}
.timeline {
  padding: 16px 18px 16px 32px;
  overflow: auto;
  background: var(--bg-primary);
  flex: 1;
}
li {
  position: relative;
  overflow-wrap: anywhere;
}
li::before,
li:not(:last-child)::after {
  content: '';
  position: absolute;
  left: -17px;
  top: 20px;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--border-strong);
}
li:first-child::before {
  background: var(--accent-color);
}
li:not(:last-child)::after {
  left: -14px;
  top: 27px;
  height: calc(100% + 5px);
  width: 1px;
  background: var(--border-color);
}
code {
  font: 11px/1.6 var(--font-mono);
  padding: 2px 6px;
  border-radius: 4px;
  background: var(--bg-tertiary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
summary {
  color: var(--accent-ink);
  cursor: pointer;
}
.actions {
  justify-content: flex-end;
}
@media (prefers-reduced-motion: no-preference) {
  .snapshot-drawer {
    animation: slide-in 160ms ease-out;
  }
}
@keyframes slide-in {
  from {
    opacity: 0;
    transform: translateX(24px);
  }
}
</style>
