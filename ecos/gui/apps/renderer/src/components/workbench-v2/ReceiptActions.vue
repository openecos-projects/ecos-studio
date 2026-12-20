<script setup lang="ts">
import { ref, watch } from 'vue'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { copyText } from './workbenchExport'
const props = defineProps<{ handle?: string; disabled?: boolean }>()
const { label } = useWorkbenchI18n()
const format = ref<'md' | 'json'>('json')
const pending = ref(false)
const message = ref('')
watch(
  () => props.handle,
  () => {
    message.value = ''
  },
)
async function issue(save: boolean) {
  const handle = props.handle
  if (!handle || props.disabled || pending.value) return
  pending.value = true
  message.value = ''
  try {
    const api = getDesktopApi()
    const receipt = await api.workspace.exportReceipt(handle)
    if (handle !== props.handle) return
    const ext = format.value
    if (save) {
      const destination = await api.dialog.saveFile({
        defaultPath: 'ecc-experiment-receipt.' + ext,
        content: ext === 'md' ? receipt.markdown : receipt.json,
        filters: [{ name: ext.toUpperCase(), extensions: [ext] }],
      })
      if (destination && handle === props.handle)
        message.value = label('Receipt saved', '已保存回执')
    } else {
      if (!(await copyText(receipt.markdown))) throw Error('clipboard')
      if (handle === props.handle) message.value = label('Receipt copied', '已复制回执')
    }
  } catch {
    if (handle === props.handle)
      message.value = label(
        'Receipt export failed. Check the workspace and try again.',
        '回执导出失败，请检查工作区后重试。',
      )
  } finally {
    pending.value = false
  }
}
</script>
<template>
  <div v-if="handle" class="wb-row receipt-actions">
    <button
      type="button"
      class="wb-button"
      :disabled="disabled || pending"
      @click="issue(false)"
    >
      {{ label('Copy Markdown receipt', '复制 Markdown 回执') }}
    </button>
    <select
      v-model="format"
      class="wb-input"
      :aria-label="label('Receipt format', '回执格式')"
      :disabled="disabled || pending"
    >
      <option value="json">.json</option>
      <option value="md">.md</option>
    </select>
    <button
      type="button"
      class="wb-button"
      :disabled="disabled || pending"
      @click="issue(true)"
    >
      {{ label('Save receipt file', '保存回执文件') }}
    </button>
    <span role="status">{{ pending ? label('Generating…', '生成中…') : message }}</span>
  </div>
</template>
<style scoped>
.receipt-actions {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-size: 13px;
}
.receipt-actions select {
  width: auto;
}
</style>
