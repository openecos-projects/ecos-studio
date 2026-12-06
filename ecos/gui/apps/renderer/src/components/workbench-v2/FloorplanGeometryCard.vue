<script setup lang="ts">
import { computed, shallowRef, useId, watch } from 'vue'
import { normalizeLocalPath, resolveContainedLocalPath } from '@ecos-studio/shared'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import {
  extractFloorplanGeometry,
  macroFocusTarget,
  parseMacroPlacements,
  type MacroFocusTarget,
  type MacroLocation,
} from './floorplanGeometry'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { stepToken } from './workspaceJourney'

const props = defineProps<{
  workspacePath?: string
  revision?: number
  floorplanState?: string
  busy?: boolean
}>()
const emit = defineEmits<{ 'locate-macro': [target: MacroFocusTarget] }>()
const { label } = useWorkbenchI18n()
const geometry = shallowRef<ReturnType<typeof extractFloorplanGeometry>>(null)
const blueprintTitle = useId()
const blueprintClip = useId()

const postPaths = [
  '04_post_floorplan_ecc/feature/post_floorplan.db.json',
  'postFloorplan_ecc/feature/postFloorplan.db.json',
]
const prePaths = [
  '02_pre_floorplan_ecc/feature/pre_floorplan.db.json',
  'preFloorplan_ecc/feature/preFloorplan.db.json',
]

async function indexedReports(workspace: string) {
  try {
    const index = await getWorkspaceResourceIndexApi()
    const root = normalizeLocalPath(workspace)
    if (normalizeLocalPath(index.root) !== root) return {}
    const report = (step: string) =>
      index.flow.steps.find((entry) => stepToken(entry.name) === step)?.resources.feature
        .db
    const post = report('postfloorplan')
    const pre = report('prefloorplan')
    return {
      post: post?.exists ? post.path : undefined,
      pre: pre?.exists ? pre.path : undefined,
    }
  } catch {
    return {}
  }
}

watch(
  [() => props.workspacePath, () => props.revision, () => props.floorplanState],
  async ([workspace], [previousWorkspace], onCleanup) => {
    if (workspace !== previousWorkspace) geometry.value = null
    if (!workspace) return
    let active = true
    onCleanup(() => {
      active = false
    })
    const read = (path: string) => readOptionalProjectTextFile(path).catch(() => null)
    const readRelative = (path: string) =>
      read(resolveContainedLocalPath(workspace, path))
    const findReport = async (paths: string[]) => {
      for (const path of paths) {
        if (!active) return null
        const model = extractFloorplanGeometry(await readRelative(path))
        if (model) return model
      }
      return null
    }
    const readIndexed = async (path?: string) =>
      active && path ? extractFloorplanGeometry(await read(path)) : null

    let next = await findReport(postPaths)
    if (active && !next) {
      const index = await indexedReports(workspace)
      next =
        (await readIndexed(index.post)) ??
        (await findReport(prePaths)) ??
        (await readIndexed(index.pre))
    }
    if (!active) return
    if (next && next.instanceBreakdown.macros.count !== 0) {
      for (const path of ['config/macro_location.tcl', 'config/macro_location.json']) {
        const macros = parseMacroPlacements(await readRelative(path))
        if (!active) return
        if (macros.length) {
          next = { ...next, macros }
          break
        }
      }
    }
    geometry.value = next
  },
  { immediate: true },
)

const format = (value: number | null, unit = '') =>
  value === null
    ? '—'
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 3 })}${unit}`
const dimensions = ({ width, height }: { width: number | null; height: number | null }) =>
  `${format(width)} × ${format(height)} µm`
const macroCount = computed(
  () =>
    geometry.value?.instanceBreakdown.macros.count ??
    (geometry.value?.macros.length || null),
)
const locateLabel = computed(() => label('Locate in Chip Viewer', '在版图查看器中定位'))
function locate(macro: MacroLocation) {
  if (!props.busy && props.workspacePath && geometry.value)
    emit('locate-macro', macroFocusTarget(macro, geometry.value.dbu))
}

const blueprint = computed(() => {
  const model = geometry.value
  if (!model?.die.width || !model.die.height) return null
  const scale = Math.min(280 / model.die.width, 154 / model.die.height)
  const width = model.die.width * scale
  const height = model.die.height * scale
  const die = { x: 12 + (280 - width) / 2, y: 12 + (154 - height) / 2, width, height }
  const coreWidth = (model.core.width ?? 0) * scale
  const coreHeight = (model.core.height ?? 0) * scale
  const core =
    coreWidth > 0 && coreHeight > 0
      ? {
          x: die.x + (width - coreWidth) / 2,
          y: die.y + (height - coreHeight) / 2,
          width: coreWidth,
          height: coreHeight,
        }
      : null
  const macros = model.macros.map((macro) => {
    const x = die.x + macro.x * scale
    const y = die.y + height - macro.y * scale
    const macroWidth = macro.width === null ? null : macro.width * scale
    const macroHeight = macro.height === null ? null : macro.height * scale
    const rect =
      macroWidth !== null && macroHeight !== null
        ? { x, y: y - macroHeight, width: macroWidth, height: macroHeight }
        : null
    return { macro, x, y, rect }
  })
  return { die, core, macros }
})
</script>

<template>
  <article v-if="geometry" class="tech-card wb-card wb-stack geometry-card">
    <h3>{{ label('Floorplan Geometry', '布局几何') }}</h3>
    <dl class="geometry-kpis tabular-nums">
      <div>
        <dt>{{ label('Die W × H', '芯片宽 × 高') }}</dt>
        <dd>{{ dimensions(geometry.die) }}</dd>
        <small
          >{{ format(geometry.die.area, ' µm²') }} ·
          {{ format(geometry.die.utilization, '%') }}</small
        >
      </div>
      <div>
        <dt>{{ label('Core W × H', '核心区宽 × 高') }}</dt>
        <dd>{{ dimensions(geometry.core) }}</dd>
        <small
          >{{ format(geometry.core.area, ' µm²') }} ·
          {{ format(geometry.core.utilization, '%') }}</small
        >
      </div>
      <div>
        <dt>{{ label('Instances / I/O Pins / Nets', '实例 / I/O 引脚 / 网络') }}</dt>
        <dd>
          {{ format(geometry.instanceCount) }} / {{ format(geometry.ioPins) }} /
          {{ format(geometry.nets) }}
        </dd>
      </div>
      <div>
        <dt>{{ label('Routing Layers / PDN', '布线层 / 电源网络') }}</dt>
        <dd>{{ format(geometry.routingLayers) }} / {{ format(geometry.pdnNets) }}</dd>
        <small
          >{{ label('Cut layers', '通孔层') }} {{ format(geometry.cutLayers) }}</small
        >
      </div>
      <div>
        <dt>{{ label('Macros', '宏单元') }}</dt>
        <dd>{{ format(macroCount) }}</dd>
        <small
          >{{ format(geometry.dbu) }} {{ label('DBU / µm', '数据库单位 / µm') }}</small
        >
      </div>
    </dl>

    <svg
      v-if="blueprint"
      class="blueprint"
      viewBox="0 0 510 178"
      :aria-labelledby="blueprintTitle"
    >
      <title :id="blueprintTitle">{{ label('Floorplan blueprint', '布局示意图') }}</title>
      <defs>
        <clipPath :id="blueprintClip"><rect v-bind="blueprint.die" /></clipPath>
      </defs>
      <rect v-bind="blueprint.die" class="die-outline" />
      <rect v-if="blueprint.core" v-bind="blueprint.core" class="core-outline" />
      <g :clip-path="`url(#${blueprintClip})`">
        <g
          v-for="{ macro, x, y, rect } in blueprint.macros"
          :key="macro.name"
          class="macro-mark"
          role="button"
          :tabindex="busy || !workspacePath ? -1 : 0"
          :aria-disabled="busy || !workspacePath"
          :aria-label="`${locateLabel} · ${macro.name}`"
          @click="locate(macro)"
          @keydown.enter.prevent="locate(macro)"
          @keydown.space.prevent="locate(macro)"
        >
          <title>{{ macro.name }}</title>
          <rect v-if="rect" v-bind="rect" />
          <circle v-else :cx="x" :cy="y" r="3" />
        </g>
      </g>
      <text x="312" y="69" class="die-label">
        {{ label('Die', '芯片') }} · {{ dimensions(geometry.die) }}
      </text>
      <text v-if="blueprint.core" x="312" y="93" class="core-label">
        {{ label('Core', '核心区') }} · {{ dimensions(geometry.core) }}
      </text>
    </svg>

    <div v-if="geometry.macros.length" class="wb-table-wrap">
      <table class="wb-table tabular-nums">
        <thead>
          <tr>
            <th scope="col">{{ label('Macro', '宏单元') }}</th>
            <th scope="col">{{ label('X / Y (µm)', 'X / Y (µm)') }}</th>
            <th scope="col">{{ label('Orientation', '朝向') }}</th>
            <th scope="col">{{ label('Chip Viewer', '版图查看器') }}</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="macro in geometry.macros" :key="macro.name">
            <th scope="row" class="font-mono-tech">{{ macro.name }}</th>
            <td>{{ format(macro.x) }} / {{ format(macro.y) }}</td>
            <td>{{ macro.orient ?? '—' }}</td>
            <td>
              <button
                type="button"
                class="wb-button"
                :disabled="busy || !workspacePath"
                @click="locate(macro)"
              >
                {{ locateLabel }}
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else-if="macroCount === 0" class="wb-muted geometry-note">
      {{ label('0 macros · standard-cell design', '0 个宏单元 · 标准单元设计') }}
    </p>
    <p v-else-if="macroCount !== null" class="wb-muted geometry-note">
      {{ label('Macro placements are unavailable.', '暂无宏单元坐标。') }}
    </p>
  </article>
  <p v-else class="wb-muted geometry-note">
    {{
      label('Geometry will appear after floorplanning.', '完成布局规划后将显示几何信息。')
    }}
  </p>
</template>

<style scoped>
.geometry-card,
.geometry-kpis > div {
  min-width: 0;
}
.geometry-card h3,
.geometry-kpis,
.geometry-note {
  margin: 0;
}
.geometry-kpis {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 145px), 1fr));
  gap: 6px;
}
.geometry-kpis > div {
  border: 1px solid var(--border-color);
  border-radius: 5px;
  padding: 8px 10px;
}
.geometry-kpis dt,
.geometry-kpis small {
  color: var(--text-secondary);
  font-size: 12px;
}
.geometry-kpis dd {
  margin: 3px 0;
}
.blueprint {
  display: block;
  width: min(100%, 620px);
  background-color: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 5px;
  font-size: 11px;
}
.die-outline {
  fill: none;
  stroke: var(--text-secondary);
}
.core-outline {
  fill: color-mix(in srgb, var(--accent-color) 10%, transparent);
  stroke: var(--accent-color);
  stroke-dasharray: 4 3;
}
.die-label,
.core-label {
  fill: var(--text-primary);
}
.macro-mark {
  fill: color-mix(in srgb, var(--accent-color) 60%, transparent);
  stroke: var(--accent-color);
}
.macro-mark[aria-disabled='false'] {
  cursor: pointer;
}
.macro-mark:is(:hover, :focus-visible)[aria-disabled='false'] {
  fill: var(--accent-color);
  stroke: var(--text-primary);
}
.geometry-note {
  font-size: 12px;
}
</style>
