<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import type { ProjectEccPdkConfigReadResult } from '@ecos-studio/shared'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'
const props = defineProps<{ projectPath: string }>()
const { label } = useWorkbenchI18n()
const config = shallowRef<ProjectEccPdkConfigReadResult>()
const failed = shallowRef(false)
watch(
  () => props.projectPath,
  async (path, _, cleanup) => {
    let current = true
    cleanup(() => {
      current = false
    })
    config.value = undefined
    failed.value = false
    try {
      const result = await getOptionalDesktopApi()?.projectEccConfig?.read(path)
      if (current && result?.exists) config.value = result
    } catch {
      if (current) failed.value = true
    }
  },
  { immediate: true },
)
const groups = computed(() =>
  Object.entries({
    lefs: config.value?.overrides.lefs ?? [],
    libs: config.value?.overrides.libs ?? [],
    external_paths: config.value?.externalPaths ?? [],
  }).filter(([, paths]) => paths.length),
)
</script>
<template>
  <p v-if="failed" class="wb-warn">
    {{ label('Could not read ecc.toml.', '无法读取 ecc.toml。') }}
  </p>
  <details v-else-if="config?.overrides.tech || groups.length" class="pdk-inputs">
    <summary>{{ label('PDK & database inputs', 'PDK 与数据库输入') }} · ecc.toml</summary>
    <p v-if="config?.overrides.tech">
      <strong>tech_lef</strong> <code>{{ config.overrides.tech }}</code>
    </p>
    <details v-for="[key, paths] in groups" :key="key">
      <summary>{{ key }} ({{ paths.length }})</summary>
      <code v-for="(path, index) in paths" :key="index">{{ path }}</code>
    </details>
  </details>
</template>
<style scoped>
.pdk-inputs {
  padding-block: 8px;
  font-size: 12px;
  overflow-wrap: anywhere;
}
summary {
  cursor: pointer;
  font-weight: 600;
}
.pdk-inputs :is(p, details),
details details code {
  display: block;
  margin: 5px 0 0 14px;
}
code {
  color: var(--text-secondary);
}
</style>
