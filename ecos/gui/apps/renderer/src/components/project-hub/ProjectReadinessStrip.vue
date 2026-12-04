<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectManifestBaseDesign } from '@ecos-studio/shared'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  design?: ProjectManifestBaseDesign
  count: number
  frequencyMhz?: number | null
}>()
const emit = defineEmits<{ navigate: [target: 'config' | 'sources' | 'details'] }>()
const t = useProjectHubI18n()
const readiness = computed(
  () =>
    [
      {
        id: 'pdk',
        ready: Boolean(
          props.design?.pdk || props.design?.pdk_root || props.design?.pdk_requirement,
        ),
        target: 'config',
      },
      { id: 'top', ready: Boolean(props.design?.top_module), target: 'config' },
      {
        id: 'clock',
        ready: Boolean(props.design?.sdc || (props.design?.clock && props.frequencyMhz)),
        target: 'config',
      },
      {
        id: 'rtl',
        ready: Boolean(props.design?.rtl_list?.length || props.design?.filelist),
        target: 'sources',
      },
      { id: 'workspaces', ready: props.count > 0, target: 'details' },
    ] as const,
)
</script>

<template>
  <div class="hub-readiness">
    <button
      v-for="item in readiness"
      :key="item.id"
      type="button"
      class="tech-card"
      @click="emit('navigate', item.target)"
    >
      <strong>{{ t(item.id) }}</strong>
      <span class="hub-pill" :data-tone="item.ready ? 'pass' : 'pending'">{{
        t(item.ready ? 'ready' : 'attention')
      }}</span>
    </button>
  </div>
</template>
