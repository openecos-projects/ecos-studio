<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import Dialog from 'primevue/dialog'
import { clockDeclarations } from './useClockInspector'
import { studioSourcesApi } from '@/api/studioSources'
import { useI18n } from '@/i18n'
import {
  reciprocalClockValue,
  rewritePrimaryClockPeriod,
  type inspectClockConstraint,
} from '@ecos-studio/shared'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{
  frequency?: number | null
  constraint: ReturnType<typeof inspectClockConstraint>
  loading: boolean
  sourcesAvailable: boolean
  sweepAvailable: boolean
  verificationAvailable?: boolean
  projectRoot?: string
  rawContent?: string
  mtimeMs?: number
  readonly?: boolean
}>()
const emit = defineEmits<{
  close: []
  source: [file: string, line?: number]
  params: []
  sweep: []
  refresh: []
  verify: []
}>()
const { w } = useWorkbenchI18n()
const { locale } = useI18n()
const label = (en: string, zh: string) => (locale.value === 'zh-CN' ? zh : en)
const frequency = ref(format(props.frequency))
const period = ref(format(reciprocalClockValue(props.frequency)))
const clocks = computed(() => clockDeclarations(props.rawContent))
const targetPeriod = computed(() => reciprocalClockValue(props.frequency))
const requestedPeriod = ref<number | null>(null)
const saving = ref(false)
const saveError = ref('')
const saved = ref<{ file: string; line: number; period: number }>()
let mounted = true
onBeforeUnmount(() => {
  mounted = false
})

watch(
  [() => props.constraint?.periodNs, targetPeriod, () => props.loading],
  ([constrained, configured, loading]) => {
    if (requestedPeriod.value !== null || loading) return
    const initial = configured ?? constrained
    period.value = format(initial)
    frequency.value = format(reciprocalClockValue(initial))
  },
  { immediate: true },
)

const rewrite = computed(() =>
  requestedPeriod.value !== null && props.rawContent !== undefined
    ? rewritePrimaryClockPeriod(props.rawContent, requestedPeriod.value)
    : null,
)
const preview = computed(() => {
  const edit = rewrite.value
  return edit?.ok && edit.previousPeriodNs !== edit.nextPeriodNs ? edit : null
})
const canSave = computed(
  () =>
    !props.loading &&
    !saving.value &&
    !props.readonly &&
    !!props.projectRoot &&
    Number.isFinite(props.mtimeMs) &&
    !!preview.value,
)

function format(value?: number | null) {
  return value == null || !Number.isFinite(value) || value <= 0
    ? ''
    : String(Number(value.toPrecision(8)))
}
function update(field: 'frequency' | 'period', event: Event) {
  const input = event.target as HTMLInputElement
  const converted = reciprocalClockValue(input.valueAsNumber)
  frequency.value = field === 'frequency' ? input.value : format(converted)
  period.value = field === 'period' ? input.value : format(converted)
  requestedPeriod.value =
    field === 'frequency' || converted === null ? converted : input.valueAsNumber
  saveError.value = ''
  saved.value = undefined
}

function refreshAfterConflict() {
  saveError.value = label(
    'The timing file changed on disk. Review the refreshed preview before saving.',
    '磁盘上的时序文件已更改。请检查更新后的预览再保存。',
  )
  emit('refresh')
}

async function save() {
  const { projectRoot, constraint, rawContent, mtimeMs } = props
  const edit = preview.value
  if (!canSave.value || !projectRoot || !constraint || !edit) return
  const file = constraint.file
  saving.value = true
  saveError.value = ''
  try {
    const latest = await studioSourcesApi.readFile(projectRoot, file)
    if (!mounted || projectRoot !== props.projectRoot) return
    if (latest.mtimeMs !== mtimeMs || latest.content !== rawContent || latest.readonly) {
      refreshAfterConflict()
      return
    }
    await studioSourcesApi.writeFile(projectRoot, file, edit.updatedContent, mtimeMs)
    if (!mounted || projectRoot !== props.projectRoot) return
    saved.value = { file, line: edit.lineNumber, period: edit.nextPeriodNs }
    requestedPeriod.value = null
    period.value = format(edit.nextPeriodNs)
    frequency.value = format(reciprocalClockValue(edit.nextPeriodNs))
    emit('refresh')
  } catch (error) {
    if (!mounted || projectRoot !== props.projectRoot) return
    const failure = typeof error === 'object' && error !== null ? error : null
    if (failure && 'code' in failure && failure.code === 'STUDIO_SOURCE_WRITE_CONFLICT') {
      refreshAfterConflict()
      return
    }
    saveError.value =
      label('Could not save the timing file.', '无法保存时序文件。') +
      ' ' +
      (failure && 'message' in failure && typeof failure.message === 'string'
        ? failure.message
        : String(error))
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Dialog
    :visible="true"
    modal
    :draggable="false"
    :closable="!saving"
    :close-on-escape="!saving"
    :header="w('clockInspector')"
    class="wb-dialog surface-popover"
    @update:visible="!$event && emit('close')"
  >
    <div class="wb-stack">
      <div v-if="targetPeriod !== null" class="wb-row">
        <strong>{{ w('configuredClock') }}</strong>
        <span class="wb-pill font-mono-tech"
          >{{ format(props.frequency) }} MHz · {{ format(targetPeriod) }} ns</span
        >
      </div>
      <p v-if="loading" role="status">{{ w('clockFileLoading') }}</p>
      <p v-else-if="!constraint" class="wb-muted">{{ w('clockFileMissing') }}</p>
      <div v-else class="wb-row">
        <code>{{ constraint.file }}</code>
        <span v-if="constraint.periodNs !== null" class="wb-pill font-mono-tech">
          {{ w('constrainedClock') }} · {{ format(constraint.periodNs) }} ns ·
          {{ format(reciprocalClockValue(constraint.periodNs)) }} MHz
        </span>
      </div>
      <div v-for="(clock, i) in clocks" :key="i" class="wb-row">
        <span class="wb-pill">{{
          clock.generated ? label('Generated', '生成时钟') : label('Primary', '主时钟')
        }}</span>
        <strong>{{ clock.name }}</strong>
        <code>{{ clock.definition }}</code>
      </div>
      <p class="wb-muted">{{ w('clockRule') }}</p>
      <div class="wb-row">
        <label class="wb-stack">
          {{ w('clockFrequency') }}
          <input
            class="wb-input"
            type="number"
            step="any"
            :disabled="saving"
            :value="frequency"
            @input="update('frequency', $event)"
          />
        </label>
        <label class="wb-stack">
          {{ w('clockPeriod') }}
          <input
            class="wb-input"
            type="number"
            step="any"
            :disabled="saving"
            :value="period"
            @input="update('period', $event)"
          />
        </label>
      </div>
      <div v-if="preview && !loading" class="wb-stack">
        <strong>{{ label('Tcl Diff Preview', 'Tcl 差异预览') }}</strong>
        <pre class="clock-diff font-mono-tech"><span>- {{ preview.beforeLine }}</span>
<span>+ {{ preview.afterLine }}</span></pre>
        <div v-if="projectRoot && Number.isFinite(mtimeMs) && !readonly">
          <button
            type="button"
            class="wb-button wb-primary"
            :disabled="!canSave"
            @click="save"
          >
            {{
              saving ? label('Saving…', '正在保存…') : label('Save to SDC', '保存到 SDC')
            }}
          </button>
        </div>
        <span v-else-if="readonly" class="wb-muted">{{
          label('Timing file is read-only.', '时序文件为只读。')
        }}</span>
      </div>
      <p v-if="rewrite && !rewrite.ok && !loading" class="wb-muted" role="status">
        {{
          rewrite.reason === 'invalid-period'
            ? label(
                'Enter a positive period that can be saved to four decimal places.',
                '请输入可保留四位小数的正数周期。',
              )
            : label(
                'Open the timing file in Sources to edit this clock definition.',
                '请在项目源文件中打开时序文件以编辑此时钟定义。',
              )
        }}
      </p>
      <p v-if="saveError" role="alert">{{ saveError }}</p>
      <div v-if="saved" class="wb-stack">
        <p role="status">
          {{ label('Saved', '已保存') }} <code>{{ saved.file }}</code> ·
          {{ saved.period }} ns
        </p>
        <div class="wb-row">
          <button
            type="button"
            class="wb-button"
            :disabled="!verificationAvailable"
            @click="emit('verify')"
          >
            {{ label('Fork Verification Branch', '派生验证分支') }}
          </button>
          <button
            type="button"
            class="wb-button"
            @click="emit('source', saved.file, saved.line)"
          >
            {{ label('Open in Sources', '在源文件中打开') }}
          </button>
        </div>
      </div>
      <div class="wb-row">
        <button
          v-if="constraint && sourcesAvailable"
          class="wb-button"
          :class="{ 'wb-primary': !canSave && !saved }"
          :disabled="saving"
          @click="emit('source', constraint.file)"
        >
          {{ w('openSdc') }}
        </button>
        <button class="wb-button" :disabled="saving" @click="emit('params')">
          {{ w('openParams') }}
        </button>
        <button
          class="wb-button"
          :disabled="saving || !sweepAvailable"
          @click="emit('sweep')"
        >
          {{ w('forkFrequency') }}
        </button>
      </div>
    </div>
  </Dialog>
</template>

<style scoped>
.clock-diff {
  overflow: auto;
  margin: 0;
  padding: 0.55rem 0.7rem;
  border: 1px solid var(--border-subtle);
  border-radius: 0.3rem;
  font-size: 0.8rem;
}

.clock-diff span:first-child {
  color: var(--danger-color);
}

.clock-diff span:last-child {
  color: var(--success-color);
}
</style>
