<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import type { WorkspaceConfigurationSummary } from '@ecos-studio/shared'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import { useWorkspace } from '@/composables/useWorkspace'
import type { PreRunConfiguration } from './preRunChecks'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{
  configuration?: WorkspaceConfigurationSummary
  inputs: PreRunConfiguration
  revision?: number
  disabled: boolean
}>()
const emit = defineEmits<{ saved: []; close: [] }>()
const { workspaceSession, currentProject, showToast, invalidateWorkspaceResources } =
  useWorkspace()
const { w, label } = useWorkbenchI18n()
const draft = ref({
  pdk: '',
  root: '',
  top: '',
  clock: '',
  frequency: null as number | null,
})
const original = ref({ ...draft.value })
const saving = ref(false)
const frequencyInput = ref<HTMLInputElement>()
defineExpose({ focusClock: () => frequencyInput.value?.focus() })
watch(
  () =>
    [
      currentProject.value?.path,
      props.revision,
      props.configuration,
      props.inputs,
    ] as const,
  () => {
    if (saving.value) return
    original.value = {
      pdk: props.configuration?.pdk || props.inputs.pdk || '',
      top: props.configuration?.topModule || props.inputs.topModule || '',
      clock: props.configuration?.clock || props.inputs.clock || '',
      frequency:
        props.configuration?.frequencyMaxMhz ?? props.inputs.frequencyMhz ?? null,
      root: props.inputs.pdkRoot ?? '',
    }
    draft.value = { ...original.value }
  },
  { immediate: true },
)
const changed = computed(
  () => JSON.stringify(draft.value) !== JSON.stringify(original.value),
)
async function save() {
  const handle = workspaceSession.value.workspaceId
  const sessionId = workspaceSession.value.sessionId
  const revision = props.revision
  if (!changed.value || !handle || revision == null || props.disabled || saving.value)
    return
  const current = draft.value
  const base = original.value
  saving.value = true
  try {
    const result = await updateWorkspaceConfigurationApi({
      commandId: crypto.randomUUID(),
      expectedWorkspaceRevision: revision,
      workspaceHandle: handle,
      ...(current.root !== base.root ? { pdkRoot: current.root.trim() } : {}),
      configuration: {
        pdk: current.pdk !== base.pdk ? { familyId: current.pdk.trim() } : {},
        design: {
          ...(current.top !== base.top ? { topModule: current.top.trim() } : {}),
          ...(current.clock !== base.clock ? { clockPort: current.clock.trim() } : {}),
        },
        parameters:
          current.frequency !== base.frequency
            ? { 'design.frequency_mhz': current.frequency }
            : {},
      },
    })
    if (sessionId !== workspaceSession.value.sessionId) return
    if (!('workspaceRevision' in result) || typeof result.workspaceRevision !== 'number')
      throw new Error(label('Missing updated revision.', '缺少更新后的修订号。'))
    workspaceSession.value.workspaceRevision = result.workspaceRevision
    original.value = { ...current }
    invalidateWorkspaceResources('all', { sessionId })
    emit('saved')
  } catch (error) {
    if (sessionId === workspaceSession.value.sessionId)
      showToast({
        severity: 'error',
        summary: label('Configuration update failed', '配置更新失败'),
        detail: error instanceof Error ? error.message : String(error),
        life: 7000,
      })
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <form class="tech-card wb-card wb-stack" @submit.prevent="save">
    <div class="wb-row">
      <h3>{{ w('sources') }}</h3>
      <button type="button" class="wb-button" @click="emit('close')">
        {{ w('close') }}
      </button>
    </div>
    <div class="design-fields">
      <label
        >PDK
        <input
          v-model="draft.pdk"
          class="wb-input"
          required
          :disabled="disabled || saving"
      /></label>
      <label
        >{{ label('PDK root', 'PDK 根目录') }}
        <input v-model="draft.root" class="wb-input" :disabled="disabled || saving"
      /></label>
      <label
        >{{ label('Top module', '顶层模块') }}
        <input
          v-model="draft.top"
          class="wb-input"
          required
          :disabled="disabled || saving"
      /></label>
      <label
        >{{ label('Clock port', '时钟端口') }}
        <input v-model="draft.clock" class="wb-input" :disabled="disabled || saving"
      /></label>
      <label
        >{{ label('Frequency (MHz)', '频率 (MHz)') }}
        <input
          v-model.number="draft.frequency"
          ref="frequencyInput"
          class="wb-input"
          min="0.000001"
          step="any"
          type="number"
          :disabled="disabled || saving"
      /></label>
    </div>
    <p v-if="inputs.rtlFilelist" class="wb-muted font-mono-tech">
      {{ inputs.rtlFilelist }}
    </p>
    <div>
      <button
        type="submit"
        class="wb-button wb-primary"
        :disabled="disabled || saving || !changed || revision == null"
      >
        {{ label('Save configuration', '保存配置') }}
      </button>
    </div>
  </form>
</template>
<style scoped>
.design-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 8px;
}
.design-fields label {
  display: grid;
  gap: 4px;
}
.design-fields input {
  min-width: 0;
}
</style>
