<script setup lang="ts">
import { computed } from 'vue'
import type { ProjectManifestBaseDesign } from '@ecos-studio/shared'
import { useProjectHubI18n } from './projectHubI18n'

const props = defineProps<{
  design?: ProjectManifestBaseDesign
  count: number
  frequencyMhz?: number | null
}>()
const emit = defineEmits<{ 'open-sources': [] }>()
const t = useProjectHubI18n()
const readiness = computed(
  () =>
    [
      {
        id: 'pdk',
        ready: Boolean(
          props.design?.pdk || props.design?.pdk_root || props.design?.pdk_requirement,
        ),
      },
      { id: 'top', ready: Boolean(props.design?.top_module) },
      {
        id: 'clock',
        ready: Boolean(props.design?.sdc || (props.design?.clock && props.frequencyMhz)),
      },
      {
        id: 'rtl',
        ready: Boolean(
          props.design?.rtl_list?.length ||
          props.design?.filelist ||
          props.design?.origin_verilog,
        ),
      },
      { id: 'workspaces', ready: props.count > 0 },
    ] as const,
)
</script>

<template>
  <ul class="hub-readiness" :aria-label="t('readiness')" role="list">
    <li v-for="item in readiness" :key="item.id">
      <button v-if="item.id === 'rtl'" type="button" @click="emit('open-sources')">
        {{ t(item.id) }} <i class="ri-arrow-right-line" aria-hidden="true" />
      </button>
      <span v-else>{{ t(item.id) }}</span>
      <span class="hub-pill" :data-tone="item.ready ? 'pass' : 'pending'">{{
        t(item.ready ? 'ready' : 'attention')
      }}</span>
    </li>
  </ul>
</template>
