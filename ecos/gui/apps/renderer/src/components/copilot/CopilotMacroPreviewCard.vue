<script setup lang="ts">
import { ui } from '@/i18n/messages'

import { computed, ref, useId } from 'vue'
import {
  placementRect,
  type CopilotMacroPlacementProposal,
  type CopilotWindowContext,
  type MacroPlacement,
  type MacroRect,
} from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import { getOptionalDesktopApi } from '@/platform/desktop'
const props = defineProps<{
  proposal: CopilotMacroPlacementProposal
  context?: CopilotWindowContext | null
  step?: string | null
}>()
const store = useCopilotStore()
const marker = useId()
const selected = ref(''),
  notice = ref(''),
  working = ref(false)
const rows = computed(() => {
  const before = new Map(props.proposal.beforePlacements.map((p) => [p.instance, p]))
  const after = new Map(props.proposal.placements.map((p) => [p.instance, p]))
  return [...new Set([...after.keys(), ...before.keys()])].map((name) => ({
    name,
    before: before.get(name),
    after: after.get(name),
  }))
})
const target = computed(
  () =>
    rows.value.find((r) => r.name === selected.value) ??
    rows.value.find((r) => coords(r.before) !== coords(r.after)) ??
    rows.value[0],
)
function coords(p?: MacroPlacement) {
  return p ? `(${p.x}, ${p.y}) ${p.orientation}` : '—'
}
function box(r: MacroRect) {
  return { x: r.lx, y: -r.hy, width: r.hx - r.lx, height: r.hy - r.ly }
}
const view = computed(() => {
  const bounds = [
    props.proposal.dieArea,
    ...props.proposal.placements.map((p) => placementRect(p)),
    ...props.proposal.beforePlacements.map((p) => placementRect(p)),
  ].filter((r) => Object.values(r).every(Number.isFinite))
  const left = Math.min(...bounds.map((r) => r.lx)),
    top = Math.max(...bounds.map((r) => r.hy))
  const width = Math.max(...bounds.map((r) => r.hx)) - left,
    height = top - Math.min(...bounds.map((r) => r.ly)),
    pad = Math.max(width, height) * 0.04
  return [left - pad, -top - pad, width + 2 * pad, height + 2 * pad].join(' ')
})
async function focus() {
  const api = getOptionalDesktopApi(),
    path = props.context?.workspacePath,
    p = target.value?.after ?? target.value?.before
  if (!api || !path || !p) return
  const step = props.proposal.step ?? props.step ?? 'pre_floorplan'
  try {
    for (const mode of ['view', 'edit'] as const) {
      const viewer = { projectPath: path, step, mode }
      if ((await api.chipViewer.isOpen(viewer)).open) {
        const r = placementRect(p),
          scale = props.proposal.dbuPerMicron
        const result = await api.chipViewer
          .visualFocusTarget({
            ...viewer,
            kind: 'bbox',
            target: [r.lx, r.ly, r.hx, r.hy].map((n) => Math.round(n * scale)).join(','),
          })
          .catch((error: unknown) => {
            if (
              mode === 'view' &&
              /VIEWER_NOT_OPEN|Chip Viewer is not open/i.test(String(error))
            )
              return null
            throw error
          })
        if (!result) continue
        notice.value = result.focused ? '' : result.message || '聚焦失败'
        return
      }
    }
    notice.value = '请先打开此步骤的版图视图。'
  } catch (e) {
    notice.value = String(e)
  }
}
async function apply() {
  working.value = true
  try {
    await store.applyMacroProposal(props.proposal)
  } finally {
    working.value = false
  }
}
</script>
<template>
  <section class="proposal">
    <strong>{{ proposal.summary }}</strong>
    <svg :viewBox="view" :aria-label="ui('宏摆位预览')">
      <defs>
        <marker
          :id="marker"
          viewBox="0 0 10 10"
          refX="9"
          refY="5"
          markerWidth="5"
          markerHeight="5"
          orient="auto"
        >
          <path d="M0 0L10 5L0 10z" fill="#fabf57" />
        </marker>
      </defs>
      <rect class="die" v-bind="box(proposal.dieArea)" />
      <rect v-if="proposal.coreArea" class="core" v-bind="box(proposal.coreArea)" />
      <rect
        v-for="p in proposal.beforePlacements"
        :key="'old' + p.instance"
        class="ghost"
        v-bind="box(placementRect(p))"
      />
      <rect
        v-for="p in proposal.placements"
        :key="p.instance"
        class="macro"
        :class="{
          invalid: proposal.validation.issues.some(
            (i) => i.severity === 'error' && i.instances.includes(p.instance),
          ),
          selected: target?.name === p.instance,
        }"
        v-bind="box(placementRect(p))"
        @click="selected = p.instance"
      >
        <title>{{ p.instance }} {{ coords(p) }}</title>
      </rect>
      <template v-for="r in rows" :key="r.name">
        <line
          v-if="
            r.before && r.after && (r.before.x !== r.after.x || r.before.y !== r.after.y)
          "
          :x1="r.before.x"
          :y1="-r.before.y"
          :x2="r.after.x"
          :y2="-r.after.y"
          :marker-end="'url(#' + marker + ')'"
        />
      </template>
    </svg>
    <table>
      <caption>
        {{
          ui('坐标与方向（µm）')
        }}
      </caption>
      <thead>
        <tr>
          <th>{{ ui('实例') }}</th>
          <th>{{ ui('修改前') }}</th>
          <th>{{ ui('修改后') }}</th>
        </tr>
      </thead>
      <tbody>
        <tr v-for="r in rows" :key="r.name">
          <td>
            <button @click="selected = r.name">{{ r.name }}</button>
          </td>
          <td>{{ coords(r.before) }}</td>
          <td>{{ coords(r.after) }}</td>
        </tr>
      </tbody>
    </table>
    <p
      role="status"
      class="validation"
      :class="{ blocked: proposal.validation.blockingCount }"
    >
      <span v-if="proposal.mpcManifestChecked">mpc66_v1 · </span>
      {{ ui('校验 ·') }} {{ proposal.validation.blockingCount }} {{ ui('个错误 ·') }}
      {{ proposal.validation.warningCount }} {{ ui('个警告') }}
    </p>
    <ul v-if="proposal.validation.issues.length">
      <li v-for="(i, n) in proposal.validation.issues" :key="n">
        {{ i.code }} · {{ i.instances.join(', ') }} {{ i.message }}
      </li>
    </ul>
    <button :disabled="!target" @click="focus">
      {{ ui('在版图视图中聚焦预览') }}
    </button>
    <button
      :disabled="
        working || proposal.status !== 'pending' || proposal.validation.blockingCount > 0
      "
      @click="apply"
    >
      {{ proposal.status === 'applied' ? ui('已应用') : ui('确认应用宏摆位') }}
    </button>
    <p v-if="notice" role="status">{{ notice }}</p>
  </section>
</template>
<style scoped>
.proposal {
  border: 1px solid #64748b77;
  border-radius: 6px;
  padding: 0.7rem;
  overflow: auto;
}
svg {
  width: 100%;
  height: 180px;
  background: #18232c;
  margin: 0.5rem 0;
}
svg rect,
line {
  vector-effect: non-scaling-stroke;
}
.die,
.core,
.ghost {
  fill: none;
  stroke: #8799a4;
}
.core {
  stroke: #cbd5e1;
  stroke-dasharray: 5 2;
}
.ghost {
  stroke: #a7b7c7;
  stroke-dasharray: 3;
}
.macro {
  cursor: pointer;
  fill: #34d39988;
  stroke: #34d399;
}
.invalid {
  fill: #f43f5e88;
  stroke: #fb7185;
}
.selected {
  stroke-width: 2.5;
}
line {
  stroke: #fabf57;
  pointer-events: none;
}
table {
  width: 100%;
  font-size: 0.85em;
  text-align: left;
}
caption {
  text-align: left;
}
button:disabled {
  opacity: 0.5;
}
button {
  font: inherit;
  border: 1px solid var(--border-color, #788999);
  border-radius: 4px;
  padding: 3px 7px;
  background: var(--bg-secondary, transparent);
}
button:hover:enabled {
  border-color: var(--accent-color, #688ee8);
}
[role='alert'] {
  color: var(--error-color, #c14c57);
}
.validation {
  padding: 4px 7px;
  border-radius: 4px;
  background: #10b9811a;
}
.validation.blocked {
  background: #f43f5e1c;
}
</style>
