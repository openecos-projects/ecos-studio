<script setup lang="ts">
import { computed } from 'vue'
import type { WorkspaceParameterCatalogEntry } from '@ecos-studio/shared'
import { useWorkspace } from '@/composables/useWorkspace'
import { useI18n } from '@/i18n'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'
import { copyText } from '../workbench-v2/workbenchExport'
import { useEccDbConfig } from './useEccDbConfig'

const props = defineProps<{
  catalog: WorkspaceParameterCatalogEntry[]
  disabled?: boolean
}>()
const emit = defineEmits<{ saved: [parameters: Map<string, unknown>] }>()
const { t } = useI18n()
const { label, w } = useWorkbenchI18n()
const { showToast } = useWorkspace()
const {
  data,
  draft,
  dirty,
  valid,
  layerEditable,
  loading,
  saving,
  isMutationLocked,
  error,
  reload,
  save,
} = useEccDbConfig(props, (parameters) => emit('saved', parameters))
defineExpose({ dirty, saving })
const resolved = computed(() =>
  [
    'tech_lef_path',
    'lef_paths',
    'lib_path',
    'sdc_path',
    'def_path',
    'verilog_path',
    'output_dir_path',
  ].map((key) => {
    const output = key === 'output_dir_path'
    const value = output ? data.value?.OUTPUT?.[key] : data.value?.INPUT[key]
    const paths = (Array.isArray(value) ? value : [value]).filter(
      (path): path is string => typeof path === 'string' && !!path,
    )
    return {
      key,
      paths,
      list: key === 'lef_paths' || key === 'lib_path',
      managed: output || key === 'def_path' || key === 'verilog_path',
    }
  }),
)
async function copy(path: string) {
  const copied = await copyText(path)
  showToast({
    severity: copied ? 'success' : 'error',
    summary: w(copied ? 'copied' : 'copyFailed'),
  })
}
</script>

<template>
  <form class="ecc-db wb-stack" @submit.prevent="save">
    <header class="wb-row">
      <i class="ri-database-2-line" aria-hidden="true" />
      <h3>{{ t('eccDbTitle') }}</h3>
      <code class="wb-muted">config/db_ecc.json</code>
      <button
        type="button"
        class="wb-button reload"
        :disabled="saving || loading"
        @click="reload()"
      >
        <i class="ri-refresh-line" aria-hidden="true" /> {{ t('stepConfigPanelReload') }}
      </button>
      <button
        type="submit"
        class="wb-button wb-primary"
        :disabled="isMutationLocked || !dirty || !valid || loading || saving || !!error"
      >
        {{ t('save') }}
      </button>
    </header>
    <p v-if="error" class="wb-bad" role="alert">{{ error }}</p>
    <p v-else-if="loading" role="status">
      {{ t('stepConfigPanelLoadingConfiguration') }}
    </p>
    <p v-else-if="isMutationLocked" class="wb-muted">
      {{ t('stepConfigSaveUnavailable') }}
    </p>
    <template v-if="data">
      <fieldset :disabled="isMutationLocked || loading || saving || !!error">
        <label>
          <code>INPUT.thread_number</code>
          <input
            v-model.number="draft.thread_number"
            class="wb-input"
            name="thread_number"
            type="number"
            min="1"
            max="256"
            step="1"
            required
          />
          <small>{{
            label(
              'Liberty / DB reader threads (1–256)',
              'Liberty / 数据库并行读取线程数（1–256）',
            )
          }}</small>
        </label>
        <label>
          <code>LayerSettings.routing_layer_1st</code>
          <input
            v-model.trim="draft.routing_layer_1st"
            class="wb-input"
            name="routing_layer_1st"
            placeholder="MET2"
            :disabled="!layerEditable"
          />
          <small>{{
            layerEditable
              ? label(
                  'First routing layer · route.bottom_layer',
                  '首个布线层 · route.bottom_layer',
                )
              : label(
                  'This ECC version does not expose route.bottom_layer.',
                  '此 ECC 版本不支持 route.bottom_layer。',
                )
          }}</small>
        </label>
        <label>
          <code>INPUT.spef_path</code>
          <input
            v-model="draft.spef_path"
            class="wb-input"
            name="spef_path"
            :placeholder="
              label('Optional parasitic SPEF path', '可选的寄生参数 SPEF 路径')
            "
          />
        </label>
        <label>
          <code>INPUT.vcd_path</code>
          <input
            v-model="draft.vcd_path"
            class="wb-input"
            name="vcd_path"
            :placeholder="
              label('Optional switching activity VCD path', '可选的翻转活动 VCD 路径')
            "
          />
        </label>
      </fieldset>
      <h4>{{ label('Resolved inputs & outputs', '已解析的输入与输出') }}</h4>
      <dl>
        <div v-for="row in resolved" :key="row.key" class="path-row">
          <dt>
            <code>{{ row.key }}</code>
            <span v-if="row.list" class="wb-pill">{{ row.paths.length }}</span>
            <small v-if="row.managed" class="wb-pill">{{
              label('Flow-managed', '流程管理')
            }}</small>
          </dt>
          <dd>
            <span v-if="!row.paths.length" class="wb-muted">—</span>
            <div v-for="(path, index) in row.paths" :key="index" class="path">
              <code :title="path"
                ><bdi dir="ltr">{{ path }}</bdi></code
              >
              <button
                class="wb-button"
                type="button"
                :aria-label="`${label('Copy path', '复制路径')}: ${path}`"
                :title="w('copy')"
                @click="copy(path)"
              >
                <i class="ri-file-copy-line" aria-hidden="true" />
              </button>
            </div>
          </dd>
        </div>
      </dl>
      <details>
        <summary>{{ label('Raw JSON', '原始 JSON') }} · db_ecc.json</summary>
        <pre class="wb-log">{{ JSON.stringify(data, null, 2) }}</pre>
      </details>
    </template>
  </form>
</template>

<style scoped>
.ecc-db {
  padding: 12px 16px;
  overflow: auto;
  font-size: 12px;
  color: var(--text-primary);
}
h3,
h4,
summary {
  font-weight: 600;
}
summary {
  cursor: pointer;
}
.reload {
  margin-inline-start: auto;
}
fieldset {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, max(245px, 45%)), 1fr));
  gap: 12px;
  min-width: 0;
  padding: 12px;
  background: var(--bg-secondary);
  border: 1px solid var(--border-color);
  border-radius: 8px;
}
label {
  display: grid;
  align-content: start;
  gap: 4px;
  min-width: 0;
  overflow-wrap: anywhere;
}
small {
  color: var(--text-secondary);
}
input,
dd {
  min-width: 0;
}
.path-row {
  display: grid;
  grid-template-columns: minmax(140px, 30%) minmax(0, 1fr);
  gap: 10px;
  padding-block: 5px;
  border-bottom: 1px solid var(--border-color);
}
dt,
.path {
  display: flex;
  align-items: center;
  gap: 6px;
}
dt {
  flex-wrap: wrap;
  align-self: start;
  min-height: 26px;
}
dd {
  max-height: 160px;
  overflow: auto;
}
.path {
  justify-content: space-between;
}
.path code {
  direction: rtl;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}
.path button {
  padding: 2px 6px;
  min-height: 24px;
}
</style>
