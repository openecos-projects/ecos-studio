<script setup lang="ts">
import { computed, onScopeDispose, ref, shallowRef, useId, watch } from 'vue'
import { normalizeLocalPath, resolveContainedLocalPath } from '@ecos-studio/shared'
import {
  readWorkspaceStepConfigurationApi,
  updateWorkspaceStepConfigurationApi,
} from '@/api/workspace'
import { getWorkspaceResourceIndexApi } from '@/api/workspaceResources'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import {
  computeFloorplanDelta,
  extractFloorplanGeometry,
  floorplanMacroCount,
  formatMacroLocationTcl,
  MACRO_ORIENTATIONS,
  macroFocusTarget,
  mergeMacroLocations,
  parseMacroPlacements,
  validateMacroPlacementDrafts,
  type MacroFocusTarget,
  type MacroLocation,
} from './floorplanGeometry'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { stepToken } from './workspaceJourney'

const props = withDefaults(
  defineProps<{
    locateAvailable?: boolean
    selectedInstance?: string | null
    workspacePath?: string
    workspaceHandle?: string
    baselineWorkspacePath?: string
    baselineLabel?: string
    revision?: number
    floorplanState?: string
    busy?: boolean
  }>(),
  { locateAvailable: true },
)
const emit = defineEmits<{
  'locate-macro': [target: MacroFocusTarget]
  'saved-macros': [count: number]
}>()
const { label } = useWorkbenchI18n()
const geometry = shallowRef<ReturnType<typeof extractFloorplanGeometry>>(null)
const baseline = shallowRef<ReturnType<typeof extractFloorplanGeometry>>(null)
const macros = shallowRef<MacroLocation[]>([])
const loading = ref(false)
const saving = ref(false)
const saveError = ref('')
const editRevision = ref<number>()
const savedRevision = ref<number>()
const drafts = ref<
  {
    id: number
    instance: string
    x: number | string
    y: number | string
    orientation: string
  }[]
>([])
let nextDraftId = 0
const editing = computed(() => editRevision.value !== undefined)
const workspace = computed(() => normalizeLocalPath(props.workspacePath ?? ''))
const baselinePath = computed(() => normalizeLocalPath(props.baselineWorkspacePath ?? ''))
const validation = computed(() =>
  validateMacroPlacementDrafts(drafts.value, geometry.value?.die, label),
)
const preview = computed(() => formatMacroLocationTcl(validation.value.entries))
const delta = computed(() => computeFloorplanDelta(geometry.value, baseline.value))
const blueprintTitle = useId()
const blueprintClip = useId()
const macroStep = 'macro_placement'

const postPaths = [
  '04_post_floorplan_ecc/feature/post_floorplan.db.json',
  'postFloorplan_ecc/feature/postFloorplan.db.json',
  'postFloorplan_ecc/feature/post_floorplan.db.json',
]
const prePaths = [
  '02_pre_floorplan_ecc/feature/pre_floorplan.db.json',
  'preFloorplan_ecc/feature/preFloorplan.db.json',
  'preFloorplan_ecc/feature/pre_floorplan.db.json',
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

const read = (path: string) => readOptionalProjectTextFile(path).catch(() => null)
const readRelative = (root: string, path: string) =>
  read(resolveContainedLocalPath(root, path))

async function findReport(root: string, paths: string[], isActive: () => boolean) {
  for (const path of paths) {
    if (!isActive()) break
    const model = extractFloorplanGeometry(await readRelative(root, path))
    if (model) return model
  }
  return null
}

async function currentReport(root: string, isActive: () => boolean) {
  if (!root) return null
  const post = await findReport(root, postPaths, isActive)
  if (post || !isActive()) return post
  const index = await indexedReports(root)
  const readIndexed = async (path?: string) =>
    isActive() && path ? extractFloorplanGeometry(await read(path)) : null
  return (
    (await readIndexed(index.post)) ??
    (await findReport(root, prePaths, isActive)) ??
    (await readIndexed(index.pre))
  )
}

async function readMacroConfiguration(workspaceHandle?: string) {
  if (!workspaceHandle) return
  try {
    const config = await readWorkspaceStepConfigurationApi({
      workspaceHandle,
      step: macroStep,
    })
    if (config?.status === 'available') {
      return config.parameters.find(({ param }) => param === 'macro.placements')?.value
    }
  } catch {
    // Older runtimes may only expose file-based placements.
  }
}

watch(
  [
    workspace,
    () => props.workspaceHandle,
    () => props.revision,
    () => props.floorplanState,
  ],
  async ([root, handle], [previousRoot, previousHandle], onCleanup) => {
    if (root !== previousRoot || handle !== previousHandle) {
      geometry.value = null
      macros.value = []
      savedRevision.value = undefined
      closeEditor()
    }
    loading.value = Boolean(root || handle)
    let active = true
    onCleanup(() => {
      active = false
    })
    const revisionAtRead = savedRevision.value
    const configuration = readMacroConfiguration(handle)
    const next = await currentReport(root, () => active)
    if (!active) return
    geometry.value = next && { ...next, macros: macros.value }
    let fileMacros: MacroLocation[] = []
    if (root && next?.instanceBreakdown.macros.count !== 0 && (next || handle)) {
      for (const path of ['config/macro_location.tcl', 'config/macro_location.json']) {
        fileMacros = parseMacroPlacements(await readRelative(root, path))
        if (!active) return
        if (fileMacros.length) break
      }
    }
    const paramPlacements = await configuration
    if (!active) return
    if (savedRevision.value === revisionAtRead) {
      macros.value = mergeMacroLocations(fileMacros, paramPlacements)
    }
    geometry.value = next && { ...next, macros: macros.value }
    loading.value = false
  },
  { immediate: true },
)

watch(
  [workspace, baselinePath],
  async ([root, compareRoot], _, onCleanup) => {
    baseline.value = null
    if (!root || !compareRoot || root === compareRoot) return
    let active = true
    onCleanup(() => {
      active = false
    })
    const model = await findReport(compareRoot, [...postPaths, ...prePaths], () => active)
    if (active) baseline.value = model
  },
  { immediate: true },
)

function closeEditor() {
  editRevision.value = undefined
  drafts.value = []
  saveError.value = ''
  saving.value = false
}
onScopeDispose(closeEditor)

function toggleEditor() {
  if (props.busy || saving.value) return
  if (editing.value) {
    closeEditor()
  } else if (!loading.value && props.revision !== undefined && props.workspaceHandle) {
    editRevision.value = Math.max(props.revision, savedRevision.value ?? props.revision)
    drafts.value = macros.value.map(({ name, x, y, orient }) => ({
      id: ++nextDraftId,
      instance: name,
      x,
      y,
      orientation: orient ?? 'R0',
    }))
  }
}

function addMacro() {
  drafts.value.push({ id: ++nextDraftId, instance: '', x: '', y: '', orientation: 'R0' })
}

function withKnownDimensions(entries: typeof validation.value.entries) {
  const names = new Set(entries.map(({ instance }) => instance))
  return mergeMacroLocations(
    macros.value.filter(({ name }) => names.has(name)),
    entries,
  )
}

async function savePlacements() {
  const { workspaceHandle } = props
  const root = workspace.value
  const revision = editRevision.value
  const { valid, entries } = validation.value
  if (
    !workspaceHandle ||
    revision === undefined ||
    !valid ||
    props.busy ||
    saving.value ||
    loading.value
  )
    return
  const isCurrent = () =>
    workspaceHandle === props.workspaceHandle &&
    root === workspace.value &&
    revision === editRevision.value
  saving.value = true
  saveError.value = ''
  try {
    const result = await updateWorkspaceStepConfigurationApi({
      commandId: crypto.randomUUID(),
      workspaceHandle,
      expectedWorkspaceRevision: revision,
      stepId: macroStep,
      parameters: { 'macro.placements': entries },
    })
    if (!isCurrent()) return
    if (
      !result ||
      !('workspaceRevision' in result) ||
      !Number.isFinite(result.workspaceRevision)
    )
      throw new Error(
        label(
          'Workspace revision unavailable after save.',
          '保存后无法获取工作区修订版本。',
        ),
      )
    savedRevision.value = result.workspaceRevision
    macros.value = withKnownDimensions(entries)
    if (geometry.value) geometry.value = { ...geometry.value, macros: macros.value }
    closeEditor()
    emit('saved-macros', entries.length)
  } catch (error) {
    if (isCurrent())
      saveError.value = error instanceof Error ? error.message : String(error)
  } finally {
    if (isCurrent()) saving.value = false
  }
}

const format = (value: number | null, unit = '') =>
  value === null
    ? '—'
    : `${value.toLocaleString(undefined, { maximumFractionDigits: 3 })}${unit}`
const dimensions = ({ width, height }: { width: number | null; height: number | null }) =>
  `${format(width)} × ${format(height)} µm`
const macroCount = computed(() => floorplanMacroCount(geometry.value))
const sign = (value: number, unit = '') => `${value > 0 ? '+' : ''}${format(value, unit)}`
const dieDelta = computed(() => {
  const { dieAreaDelta, dieAreaPercentDelta } = delta.value
  if (dieAreaDelta === null) return null
  return dieAreaPercentDelta === null
    ? sign(dieAreaDelta, ' µm²')
    : `${sign(dieAreaDelta, ' µm²')} (${sign(dieAreaPercentDelta, '%')})`
})
const locateLabel = computed(() => label('Locate in Chip Viewer', '在版图查看器中定位'))
const canLocate = computed(
  () =>
    props.locateAvailable && !props.busy && Boolean(workspace.value) && !editing.value,
)
function locate(macro: MacroLocation) {
  if (canLocate.value && geometry.value)
    emit('locate-macro', macroFocusTarget(macro, geometry.value.dbu))
}

const blueprint = computed(() => {
  const model = geometry.value
  if (!model?.die.width || !model.die.height) return null
  const compareDie = delta.value.dimensionsChanged ? baseline.value?.die : null
  const maxWidth = Math.max(model.die.width, compareDie?.width ?? 0)
  const maxHeight = Math.max(model.die.height, compareDie?.height ?? 0)
  const scale = Math.min(280 / maxWidth, 154 / maxHeight)
  const width = model.die.width * scale
  const height = model.die.height * scale
  const x = 12 + (280 - maxWidth * scale) / 2
  const bottom = 89 + (maxHeight * scale) / 2
  const die = { x, y: bottom - height, width, height }
  const baselineDie =
    compareDie?.width && compareDie.height
      ? {
          x,
          y: bottom - compareDie.height * scale,
          width: compareDie.width * scale,
          height: compareDie.height * scale,
        }
      : null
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
  const placements = editing.value
    ? withKnownDimensions(validation.value.entries)
    : macros.value
  const marks = placements.map((macro) => {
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
  return { die, core, baselineDie, macros: marks }
})
</script>

<template>
  <article
    v-if="geometry || (workspaceHandle && revision !== undefined)"
    class="tech-card wb-card wb-stack geometry-card"
  >
    <header class="wb-row geometry-heading">
      <h3>{{ label('Floorplan Geometry', '布局几何') }}</h3>
      <span v-if="geometry && baseline" class="wb-pill baseline-pill">
        {{ label('vs', '对比') }} {{ baselineLabel || label('Baseline', '基线') }}
      </span>
      <button
        v-if="workspaceHandle && revision !== undefined"
        type="button"
        class="wb-button macro-toggle"
        :aria-expanded="editing"
        :disabled="busy || saving || (!editing && loading)"
        @click="toggleEditor"
      >
        {{ editing ? label('Cancel', '取消') : label('Edit Macros', '编辑宏约束') }}
      </button>
    </header>
    <dl v-if="geometry" class="geometry-kpis tabular-nums">
      <div>
        <dt>{{ label('Die W × H', '芯片宽 × 高') }}</dt>
        <dd>{{ dimensions(geometry.die) }}</dd>
        <small
          >{{ format(geometry.die.area, ' µm²') }} ·
          {{ format(geometry.die.utilization, '%') }}</small
        >
        <span
          v-if="dieDelta !== null"
          class="wb-pill geometry-delta"
          data-metric="die-area"
        >
          {{ label('Die Area', '芯片面积') }} {{ dieDelta }}
        </span>
      </div>
      <div>
        <dt>{{ label('Core W × H', '核心区宽 × 高') }}</dt>
        <dd>{{ dimensions(geometry.core) }}</dd>
        <small
          >{{ format(geometry.core.area, ' µm²') }} ·
          {{ format(geometry.core.utilization, '%') }}</small
        >
        <span
          v-if="delta.coreUtilizationDeltaPp !== null"
          class="wb-pill geometry-delta"
          data-metric="core-util"
        >
          {{ label('Core Util', '核心区利用率') }}
          {{ sign(delta.coreUtilizationDeltaPp, ' pp') }}
        </span>
      </div>
      <div>
        <dt>{{ label('Instances / I/O Pins / Nets', '实例 / I/O 引脚 / 网络') }}</dt>
        <dd>
          {{ format(geometry.instanceCount) }} / {{ format(geometry.ioPins) }} /
          {{ format(geometry.nets) }}
        </dd>
        <span
          v-if="delta.instanceCountDelta !== null"
          class="wb-pill geometry-delta"
          data-metric="instances"
        >
          {{ label('Instances', '实例') }} {{ sign(delta.instanceCountDelta) }}
        </span>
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
        <span
          v-if="delta.macroCountDelta !== null"
          class="wb-pill geometry-delta"
          data-metric="macros"
        >
          {{ sign(delta.macroCountDelta) }}
        </span>
      </div>
    </dl>
    <p v-else class="wb-muted geometry-note">
      {{
        label(
          'Geometry will appear after floorplanning.',
          '完成布局规划后将显示几何信息。',
        )
      }}
    </p>

    <svg
      v-if="geometry && blueprint"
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
          :tabindex="canLocate ? 0 : -1"
          :aria-disabled="!canLocate"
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
      <rect
        v-if="blueprint.baselineDie"
        v-bind="blueprint.baselineDie"
        class="baseline-die-outline"
      >
        <title>{{ label('Baseline Die outline', '基线芯片轮廓') }}</title>
      </rect>
      <text x="312" y="69" class="die-label">
        {{ label('Die', '芯片') }} · {{ dimensions(geometry.die) }}
      </text>
      <text v-if="blueprint.core" x="312" y="93" class="core-label">
        {{ label('Core', '核心区') }} · {{ dimensions(geometry.core) }}
      </text>
      <text
        v-if="blueprint.baselineDie && baseline"
        x="312"
        y="117"
        class="baseline-die-label"
      >
        {{ label('Baseline Die', '基线芯片') }} · {{ dimensions(baseline.die) }}
      </text>
    </svg>

    <form v-if="editing" class="wb-stack macro-editor" @submit.prevent="savePlacements">
      <fieldset class="wb-stack" :disabled="busy || saving">
        <div v-if="drafts.length" class="wb-table-wrap">
          <table class="wb-table tabular-nums">
            <thead>
              <tr>
                <th scope="col">{{ label('Instance', '实例') }}</th>
                <th scope="col">X (µm)</th>
                <th scope="col">Y (µm)</th>
                <th scope="col">{{ label('Orientation', '朝向') }}</th>
                <th scope="col">{{ label('Remove', '移除') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(draft, index) in drafts" :key="draft.id">
                <td>
                  <input
                    v-model="draft.instance"
                    class="wb-input"
                    :aria-label="`${label('Instance', '实例')} ${index + 1}`"
                  />
                </td>
                <td>
                  <input
                    v-model="draft.x"
                    type="number"
                    step="any"
                    class="wb-input coordinate"
                    :aria-label="`X (µm) · ${index + 1}`"
                  />
                </td>
                <td>
                  <input
                    v-model="draft.y"
                    type="number"
                    step="any"
                    class="wb-input coordinate"
                    :aria-label="`Y (µm) · ${index + 1}`"
                  />
                </td>
                <td>
                  <select
                    v-model="draft.orientation"
                    class="wb-input"
                    :aria-label="`${label('Orientation', '朝向')} ${index + 1}`"
                  >
                    <option
                      v-if="
                        !MACRO_ORIENTATIONS.some((option) => option === draft.orientation)
                      "
                      :value="draft.orientation"
                      disabled
                    >
                      {{ draft.orientation }}
                    </option>
                    <option v-for="orientation in MACRO_ORIENTATIONS" :key="orientation">
                      {{ orientation }}
                    </option>
                  </select>
                </td>
                <td>
                  <button
                    type="button"
                    class="wb-button"
                    :aria-label="`${label('Remove', '移除')} ${index + 1}`"
                    @click="drafts.splice(index, 1)"
                  >
                    {{ label('Remove', '移除') }}
                  </button>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="wb-row">
          <button type="button" class="wb-button" @click="addMacro">
            {{ label('Add Macro', '添加宏约束') }}
          </button>
          <button
            type="submit"
            class="wb-button wb-primary"
            :disabled="!validation.valid || loading"
          >
            {{
              saving
                ? label('Saving…', '正在保存…')
                : label('Save Placements', '保存宏摆放')
            }}
          </button>
        </div>
      </fieldset>
      <ul
        v-if="validation.errors.length"
        class="wb-bad macro-messages"
        aria-live="polite"
      >
        <li v-for="error in validation.errors" :key="error">{{ error }}</li>
      </ul>
      <ul
        v-if="validation.warnings.length"
        class="wb-warn macro-messages"
        aria-live="polite"
      >
        <li v-for="warning in validation.warnings" :key="warning">{{ warning }}</li>
      </ul>
      <p v-if="saveError" class="wb-bad geometry-note" role="alert">{{ saveError }}</p>
      <div>
        <div class="geometry-note">{{ label('Live Tcl Preview', '实时 Tcl 预览') }}</div>
        <pre class="macro-preview font-mono-tech">{{ preview || '—' }}</pre>
      </div>
    </form>
    <div v-else-if="macros.length" class="wb-table-wrap">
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
          <tr
            v-for="macro in macros"
            :key="macro.name"
            :class="{ 'layout-match': selectedInstance === macro.name }"
          >
            <th scope="row" class="font-mono-tech">{{ macro.name }}</th>
            <td>{{ format(macro.x) }} / {{ format(macro.y) }}</td>
            <td>{{ macro.orient ?? '—' }}</td>
            <td>
              <button
                type="button"
                class="wb-button"
                :disabled="!canLocate || !geometry"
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
.geometry-card .wb-button {
  transition: none;
}
.macro-toggle {
  margin-inline-start: auto;
}
.baseline-pill,
.geometry-delta {
  background: var(--bg-tertiary);
  color: var(--text-secondary);
}
.geometry-delta {
  display: table;
  margin-top: 4px;
  white-space: normal;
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
.baseline-die-outline {
  fill: none;
  stroke: var(--text-secondary);
  stroke-dasharray: 3 3;
  pointer-events: none;
}
.baseline-die-label {
  fill: var(--text-secondary);
}
.core-outline {
  fill: color-mix(in srgb, var(--accent-color) 10%, var(--bg-secondary));
  stroke: var(--accent-color);
  stroke-dasharray: 4 3;
}
.die-label,
.core-label {
  fill: var(--text-primary);
}
.macro-mark {
  fill: color-mix(in srgb, var(--accent-color) 60%, var(--bg-secondary));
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
.macro-editor fieldset {
  margin: 0;
  border: 0;
  padding: 0;
  min-width: 0;
}
.macro-editor .wb-input {
  width: 100%;
  min-width: 90px;
}
.macro-editor .coordinate {
  min-width: 70px;
}
.macro-messages {
  margin: 0;
  padding-inline-start: 20px;
  font-size: 12px;
}
.macro-preview {
  margin: 4px 0 0;
  padding: 8px 10px;
  max-height: 120px;
  overflow: auto;
  border: 1px solid var(--border-color);
  border-radius: 5px;
  background: var(--bg-secondary);
  color: var(--text-primary);
  font-size: 12px;
}
</style>

<style scoped>
.layout-match {
  background: var(--p-highlight-background, #23709444);
}
</style>
