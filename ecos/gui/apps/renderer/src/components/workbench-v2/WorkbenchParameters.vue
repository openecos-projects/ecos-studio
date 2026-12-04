<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { EccWorkspaceStepConfigurationReadResult } from '@ecos-studio/shared'
import { readWorkspaceStepConfigurationApi } from '@/api/workspace'
import { sameFlowStepName, StepEnum } from '@/api/type'
import { configurableFlowStep } from '@/composables/stepConfigDialogState'
import WorkspaceStepConfigDialog from '@/components/WorkspaceStepConfigDialog.vue'
import type { createStepConfigSession } from '@/components/step-config/stepConfigSession'
import { toStepParameterMeta } from '@/components/step-config/stepConfigMetadata'
import PpaRecipeBar from './PpaRecipeBar.vue'
import {
  buildPpaRecipes,
  type PpaRecipe,
  type RecipeId,
  type RecipeMetrics,
  type RecipeParameter,
} from './ppaRecipes'
import type { JourneyStep } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  workspaceHandle?: string
  revision?: number
  steps: JourneyStep[]
  step?: string
  metrics: RecipeMetrics
  recipe?: RecipeId
  applyRequest: number
  busy: boolean
}>()
const emit = defineEmits<{
  fork: [recipe: PpaRecipe]
  select: [recipe: RecipeId]
  selectStep: [step: string]
  configuration: []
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
  { step: StepEnum.PLACEMENT, keys: ['place.target_density', 'place.stop_overflow'] },
  { step: StepEnum.CTS, keys: ['cts.max_fanout'] },
]
type Available = Extract<EccWorkspaceStepConfigurationReadResult, { status: 'available' }>
const records = shallowRef<{ step: StepEnum; keys: string[]; config: Available }[]>([])
const notice = shallowRef('')
const loading = shallowRef(false)
const sessionRef = shallowRef<ReturnType<typeof createStepConfigSession>>()
const parameters = computed<RecipeParameter[]>(() =>
  records.value.flatMap(({ keys, config }) =>
    config.parameters.flatMap((record) => {
      if (!keys.includes(record.param) || typeof record.value !== 'number') return []
      const [min, max] = record.range ?? []
      return [
        {
          key: record.param,
          current: record.value,
          step: config.stepId,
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
    session.updateDraft(step, {
      ...session.draftFor(step),
      ...Object.fromEntries(changes.map(({ key, proposed }) => [key, proposed])),
    })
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
function rememberSession(session: ReturnType<typeof createStepConfigSession>) {
  sessionRef.value = session
}
</script>

<template>
  <WorkspaceStepConfigDialog
    inline
    :initial-step="selected"
    :initial-step-request="applyRequest"
    @select="emit('selectStep', $event)"
  >
    <template #toolbar="{ session, locked }">
      <div class="wb-stack wb-card" :ref="() => rememberSession(session)">
        <PpaRecipeBar
          :parameters="parameters"
          :metrics="metrics"
          :selected="recipe"
          :busy="busy || locked || loading"
          @select="emit('select', $event)"
          @fill="fill(session, $event)"
          @fork="emit('fork', $event)"
        />
        <div class="wb-row">
          <button class="wb-button" @click="emit('configuration')">
            {{ w('sources') }}
          </button>
          <p v-if="notice" role="status">{{ notice }}</p>
        </div>
      </div>
    </template>
  </WorkspaceStepConfigDialog>
</template>
