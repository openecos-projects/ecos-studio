<script setup lang="ts">
import { computed, shallowRef, ref, watch } from 'vue'
import type { ChipViewerSelectionEvent } from '@ecos-studio/shared'
import { copyText } from './workbenchExport'
import { useWorkbenchI18n } from './workbenchV2I18n'
const props = defineProps<{ selection?: ChipViewerSelectionEvent }>()
const dismissed = shallowRef<ChipViewerSelectionEvent>()
const feedback = ref('')
const { w, label } = useWorkbenchI18n()
const name = computed(
  () =>
    props.selection?.pinName ||
    props.selection?.instanceName ||
    props.selection?.netName ||
    String(props.selection?.shapeId ?? ''),
)
watch(
  () => props.selection,
  () => (feedback.value = ''),
)
async function copy() {
  const selected = props.selection
  const ok = await copyText(name.value)
  if (selected === props.selection) feedback.value = w(ok ? 'copied' : 'copyFailed')
}
</script>
<template>
  <aside
    v-if="selection && selection.shapeId !== null && selection !== dismissed"
    class="wb-row tech-card layout-selection"
    :aria-label="label('Layout selection', '版图选择')"
  >
    <strong>{{ selection.ownerType || label('Layout selection', '版图选择') }}</strong>
    <code>{{ name }}</code>
    <span
      v-for="(field, key) in {
        master: selection.masterName,
        kind: selection.cellKind,
        layer: selection.layerName,
        net: selection.netName,
      }"
      :key="key"
      v-show="field"
      class="wb-pill"
      >{{ field }}</span
    >
    <button class="wb-button" @click="copy">{{ label('Copy name', '复制名称') }}</button>
    <span v-if="feedback" role="status">{{ feedback }}</span>
    <button class="wb-button" @click="dismissed = selection">
      {{ label('Dismiss', '关闭') }}
    </button>
  </aside>
</template>
<style scoped>
.layout-selection {
  position: absolute;
  right: 16px;
  bottom: 16px;
  z-index: 20;
  max-width: min(640px, calc(100% - 32px));
  padding: 6px 10px;
  border-radius: 14px;
  box-shadow: var(--shadow-popover);
  background: var(--bg-secondary);
  font-size: 12px;
}
.layout-selection :is(code, span) {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}
</style>
