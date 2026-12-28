<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type {
  EccWorkspaceStepConfigurationReadResult,
  WorkspaceIterationSnapshot,
} from '@ecos-studio/shared'
import { readWorkspaceStepConfigurationApi } from '@/api/workspace'
import { sameFlowStepName, StepEnum } from '@/api/type'
import { configurableFlowStep } from '@/composables/stepConfigDialogState'
import WorkspaceStepConfigDialog from '@/components/WorkspaceStepConfigDialog.vue'
import {
  type createStepConfigSession,
  workspaceParameterKey,
} from '@/components/step-config/stepConfigSession'
import { toStepParameterMeta } from '@/components/step-config/stepConfigMetadata'
import ParameterSnapshotDrawer from './ParameterSnapshotDrawer.vue'
import PpaRecipeBar from './PpaRecipeBar.vue'
import {
  buildPpaRecipes,
  type PpaRecipe,
  type RecipeId,
  type RecipeMetrics,
  type RecipeParameter,
} from './ppaRecipes'
import { prepareSnapshot } from './workbenchSnapshots'
import type { JourneyStep } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = withDefaults(
  defineProps<{
    workspaceHandle?: string
    revision?: number
    steps: JourneyStep[]
    configKey?: string
    step?: string
    metrics: RecipeMetrics
    recipe?: RecipeId
    applyRequest: number
    busy: boolean
    sweepAvailable?: boolean
    snapshot?: WorkspaceIterationSnapshot
    snapshots?: WorkspaceIterationSnapshot[]
  }>(),
  { snapshots: () => [] },
)
const emit = defineEmits<{
  fork: [recipe: PpaRecipe]
  select: [recipe: RecipeId]
  selectStep: [step: string]
  configuration: []
  sweep: [recipe: PpaRecipe]
  saved: [sets: string[], source: NonNullable<WorkspaceIterationSnapshot['source']>]
  snapshotHandled: []
  'apply-snapshot': [snapshot: WorkspaceIterationSnapshot]
  'fork-snapshot': [snapshot: WorkspaceIterationSnapshot]
}>()
const { label, w } = useWorkbenchI18n()
const selected = computed(() =>
  props.step ? configurableFlowStep(props.step) : undefined,
)
const targets = [
  {
    step: StepEnum.PRE_FLOORPLAN,
    keys: ['floorplan.core_util', 'floorplan.die_builder.mode'],
  },
  {
    step: StepEnum.PLACEMENT,
    keys: ['place.target_density', 'place.stop_overflow', 'place.cell_padding_sites'],
  },
  { step: StepEnum.CTS, keys: ['cts.max_fanout', 'cts.skew_bound'] },
]
type Available = Extract<EccWorkspaceStepConfigurationReadResult, { status: 'available' }>
const records = shallowRef<{ step: StepEnum; keys: string[]; config: Available }[]>([])
const notice = shallowRef('')
const loading = shallowRef(false)
const restoring = shallowRef(false)
const editor = shallowRef<InstanceType<typeof WorkspaceStepConfigDialog>>()
const recipeValues = new Map<string, unknown>()
let restored = false
const sessionRef = shallowRef<ReturnType<typeof createStepConfigSession>>()
const parameters = computed<RecipeParameter[]>(() =>
  records.value.flatMap(({ keys, config }) =>
    config.parameters.flatMap((record) => {
      if (!keys.includes(record.param)) return []
      const current =
        record.param === 'cts.skew_bound' &&
        typeof record.value === 'string' &&
        record.value.trim()
          ? Number(record.value)
          : record.value
      if (typeof current !== 'number' || !Number.isFinite(current)) return []
      const firstAffected =
        'firstAffected' in record && typeof record.firstAffected === 'string'
          ? record.firstAffected
          : undefined
      if (
        firstAffected &&
        !props.steps.some(
          ({ id, state }) => sameFlowStepName(id, firstAffected) && state !== 'skipped',
        )
      )
        return []
      const [min, max] = record.range ?? []
      return [
        {
          key: record.param,
          current,
          step: config.stepId,
          support: 'support' in record ? record.support : undefined,
          firstAffected,
          integer: /^(?:int|integer)$/.test(record.type),
          range: [
            typeof min === 'number' ? min : null,
            typeof max === 'number' ? max : null,
          ],
        },
      ]
    }),
  ),
)
const metrics = computed(() => {
  const mode = records.value
    .flatMap(({ config }) => config.parameters)
    .find(({ param }) => param === 'floorplan.die_builder.mode')?.value
  return {
    ...props.metrics,
    dieMode: typeof mode === 'string' ? mode : props.metrics.dieMode,
  }
})
watch(
  () =>
    [
      props.workspaceHandle,
      props.revision,
      props.steps.map(({ id }) => id).join('\0'),
    ] as const,
  async ([workspaceHandle, revision], _, cleanup) => {
    records.value = []
    loading.value = Boolean(workspaceHandle)
    if (!workspaceHandle) return
    let current = true
    cleanup(() => {
      current = false
    })
    const results = await Promise.all(
      targets.map(async (target) => {
        const step = props.steps.find(({ id }) => sameFlowStepName(id, target.step))
        if (!step) return []
        try {
          const config = await readWorkspaceStepConfigurationApi({
            workspaceHandle,
            expectedWorkspaceRevision: revision,
            step: step.id,
          })
          return config.status === 'available' ? [{ ...target, config }] : []
        } catch {
          return []
        }
      }),
    )
    if (current) {
      records.value = results.flat()
      loading.value = false
    }
  },
  { immediate: true },
)
function fill(session: ReturnType<typeof createStepConfigSession>, recipe: PpaRecipe) {
  for (const { step: runtimeStep, config } of records.value) {
    const changes = recipe.changes.filter((change) => change.step === config.stepId)
    if (!changes.length) continue
    const step = configurableFlowStep(runtimeStep)
    if (!step) continue
    if (!session.draftFor(step))
      session.load(
        step,
        config.stepId,
        config.workspaceRevision,
        Object.fromEntries(config.parameters.map(({ param, value }) => [param, value])),
        Object.fromEntries(
          config.parameters.map((record) => [record.param, toStepParameterMeta(record)]),
        ),
      )
    const draft = { ...session.draftFor(step) }
    for (const { key, proposed } of changes) {
      // ECC can expose CTS skew as a decimal string. Preserve the catalog type.
      const value = typeof draft[key] === 'string' ? String(proposed) : proposed
      recipeValues.set(workspaceParameterKey(config.stepId, key), value)
      draft[key] = value
    }
    session.updateDraft(step, draft)
  }
  if (recipe.changes[0]) emit('selectStep', recipe.changes[0].step)
  notice.value = recipe.changes.length
    ? label('Recipe changes are staged for review.', '方案变更已暂存，等待审查。')
    : label('No timing changes are eligible.', '没有可应用的时序变更。')
}
let applied = 0
watch(
  [() => props.applyRequest, loading, sessionRef],
  ([request, busy, session]) => {
    if (!request || applied === request || busy || !session || props.busy) return
    const recipe = buildPpaRecipes(
      parameters.value,
      metrics.value,
      'balanced',
      label,
    ).find(({ id }) => id === 'timing')
    if (recipe) {
      applied = request
      fill(session, recipe)
    }
  },
  { immediate: true, flush: 'post' },
)
watch(
  [() => props.snapshot, sessionRef, editor],
  async ([snapshot, session, dialog], _, cleanup) => {
    if (!snapshot || !session || !dialog) return
    const { workspaceHandle, revision } = props
    if (
      !workspaceHandle ||
      revision === undefined ||
      props.busy ||
      session.pending.value.size
    ) {
      notice.value = label(
        'Finish pending parameter edits before applying a snapshot.',
        '请先完成待处理的参数编辑，再应用快照。',
      )
      emit('snapshotHandled')
      return
    }
    let current = true
    cleanup(() => {
      current = false
    })
    restoring.value = true
    try {
      const stage = await prepareSnapshot(
        snapshot,
        props.steps,
        workspaceHandle,
        revision,
      )
      if (!current || workspaceHandle !== props.workspaceHandle) return
      if (revision !== props.revision || props.busy || session.pending.value.size) {
        notice.value = label(
          'Workspace parameters changed. Apply the snapshot again.',
          '工作区参数已更改，请重新应用快照。',
        )
        return
      }
      const step = stage(session)
      if (!session.pending.value.size) {
        notice.value = label(
          'These snapshot values are already applied.',
          '此快照的参数值已应用。',
        )
        return
      }
      restored = true
      if (step) emit('selectStep', step)
      await dialog.requestSave()
    } catch (error) {
      if (current)
        notice.value = label(
          `Unable to apply snapshot · ${String(error)}`,
          `无法应用快照 · ${String(error)}`,
        )
    } finally {
      restoring.value = false
      if (current) emit('snapshotHandled')
    }
  },
  { flush: 'post' },
)

function recordSave(parameters: Map<string, unknown>) {
  const sets = Array.from(parameters, ([key, value]) => `${key}=${JSON.stringify(value)}`)
  const fromRecipe = Array.from(parameters).some(
    ([key, value]) => recipeValues.get(key) === value,
  )
  for (const key of parameters.keys()) recipeValues.delete(key)
  emit('saved', sets, restored ? 'restore' : fromRecipe ? 'recipe' : 'manual')
}
watch(
  () => sessionRef.value?.pending.value.size,
  (size) => {
    if (!size) {
      restored = false
      recipeValues.clear()
    }
  },
)

function rememberSession(session: ReturnType<typeof createStepConfigSession>) {
  sessionRef.value = session
}
</script>

<template>
  <WorkspaceStepConfigDialog
    ref="editor"
    inline
    :config-key="configKey"
    :initial-step="selected"
    :initial-step-request="applyRequest"
    @select="emit('selectStep', $event)"
    @saved="recordSave"
  >
    <template #toolbar="{ session, locked }">
      <div class="wb-stack wb-card" :ref="() => rememberSession(session)">
        <PpaRecipeBar
          :parameters="parameters"
          :metrics="metrics"
          :selected="recipe"
          :open-request="applyRequest"
          :busy="busy || locked || loading || restoring"
          :sweep-available="sweepAvailable"
          @select="emit('select', $event)"
          @fill="fill(session, $event)"
          @fork="emit('fork', $event)"
          @sweep="emit('sweep', $event)"
        />
        <div class="wb-row parameter-toolbar">
          <button class="wb-button" @click="emit('configuration')">
            {{ w('sources') }}
          </button>
          <ParameterSnapshotDrawer
            :snapshots="snapshots"
            :disabled="busy || locked || restoring"
            @apply="emit('apply-snapshot', $event)"
            @fork="emit('fork-snapshot', $event)"
          />
        </div>
        <p v-if="notice" role="status">{{ notice }}</p>
      </div>
    </template>
  </WorkspaceStepConfigDialog>
</template>

<style scoped>
.parameter-toolbar {
  justify-content: space-between;
}
</style>
