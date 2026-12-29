<script setup lang="ts">
import { formatLocale } from '@/i18n/messages'
import { computed, ref } from 'vue'
import type { ExperimentReadiness, WorkspaceSlimPreview } from '@ecos-studio/shared'
import { formatBytes } from '../storage/storageModel'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'

const props = defineProps<{ handle: string; data: ExperimentReadiness }>()
const emit = defineEmits<{ cleaned: [bytes: number] }>()
const { label } = useWorkbenchI18n()
const selected = ref(props.data.slimCandidates?.[0]?.id ?? '')
const preview = ref<WorkspaceSlimPreview>()
const busy = ref(false)
const message = ref('')
const pressure = computed(() => props.data.diskWatermark)
const warning = computed(() => pressure.value === 'yellow' || pressure.value === 'red')
function reset() {
  preview.value = undefined
  message.value = ''
}
async function run() {
  if (busy.value || !selected.value) return
  busy.value = true
  const plan = preview.value
  reset()
  try {
    const api = getDesktopApi().workspace
    if (plan) {
      const result = await api.slimIntermediates(
        props.handle,
        selected.value,
        plan.previewId,
      )
      emit('cleaned', result.freedBytes)
    } else {
      const result = await api.previewSlim(props.handle, selected.value)
      if (result.targetPaths.length) preview.value = result
      else
        message.value = label(
          'No intermediate files to remove.',
          '没有可清理的中间文件。',
        )
    }
  } catch {
    message.value = label(
      'Cleanup unavailable. Check for changes or active runs and preview again.',
      '暂时无法清理，请检查工作区是否有变化或正在运行，再重新预览。',
    )
  } finally {
    busy.value = false
  }
}
</script>
<template>
  <div class="slim">
    <p
      v-if="pressure && data.diskUsedPercent != null"
      :class="pressure === 'red' ? 'wb-bad' : warning ? 'wb-warn' : 'wb-good'"
    >
      {{ label('Project disk used', '项目磁盘已用') }}
      {{ Math.floor(data.diskUsedPercent * 10) / 10 }}% ·
      {{
        pressure === 'red'
          ? label(
              'Red · Free space before running to avoid write failures.',
              '红色预警 · 请先释放空间再运行，避免写入失败。',
            )
          : warning
            ? label(
                'Yellow · Clear old outputs before routing.',
                '黄色预警 · 建议在布线前清理旧工作区。',
              )
            : label('Green', '绿色')
      }}
    </p>
    <div class="wb-row">
      <select
        v-if="data.slimCandidates?.length"
        v-model="selected"
        class="wb-input"
        :disabled="busy"
        :aria-label="label('Old workspace', '旧工作区')"
        @change="reset"
      >
        <option v-for="item in data.slimCandidates" :key="item.id" :value="item.id">
          {{ item.name }} · {{ item.id }}
        </option>
      </select>
      <button
        v-if="!preview"
        type="button"
        class="wb-button"
        :disabled="busy || !selected"
        @click="run"
      >
        {{
          warning
            ? label('Free space in an old workspace', '瘦身清理旧工作区释放空间')
            : label('Clean up and keep sources', '保源码瘦身清理')
        }}
      </button>
      <small v-if="!selected">{{
        label('No inactive workspaces in this project.', '本项目暂无空闲的旧工作区。')
      }}</small>
    </div>
    <div v-if="preview" class="plan">
      <strong
        >{{ label('Clean up and keep sources', '保源码瘦身清理') }} ·
        {{ selected }}</strong
      >
      <details>
        <summary>
          {{ preview.targetPaths.length }} {{ label('files', '个文件') }} ·
          {{ formatBytes(preview.reclaimableBytes) }}
        </summary>
        <small>{{ preview.reclaimableBytes.toLocaleString(formatLocale()) }} B</small>
        <ul>
          <li data-user-content v-for="path in preview.targetPaths" :key="path">
            {{ path }}
          </li>
        </ul>
      </details>
      <p>
        {{
          label(
            'Keep RTL, settings, summaries, previews and receipts',
            '保留源码、配置、摘要、预览和回执',
          )
        }}
        ({{ preview.preservedSummary.files }})
      </p>
      <p class="wb-warn">
        {{
          label(
            'Deletion is permanent. Resume or layout viewing may require a rerun.',
            '删除不可撤销，续跑或查看版图可能需要重跑。',
          )
        }}
      </p>
      <div class="wb-row">
        <button type="button" class="wb-button" @click="reset">
          {{ label('Cancel', '取消') }}
        </button>
        <button type="button" class="wb-button wb-bad" @click="run">
          {{ label('Confirm cleanup', '确认清理') }}
        </button>
      </div>
    </div>
    <p role="status">
      {{ busy ? label('Checking workspace…', '正在处理工作区…') : message }}
    </p>
  </div>
</template>
<style scoped>
.slim,
.plan {
  display: grid;
  gap: 5px;
  min-width: 0;
  margin-block: 6px;
}
select {
  max-width: 100%;
}
.plan {
  border: 1px solid var(--border-color);
  border-radius: 6px;
  padding: 8px;
}
summary {
  cursor: pointer;
}
ul {
  max-height: 120px;
  overflow: auto;
  padding-inline-start: 18px;
}
p:empty {
  display: none;
}
</style>
