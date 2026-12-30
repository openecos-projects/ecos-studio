<script setup lang="ts">
import type { DesktopRtlStudioPreviewDraftResult } from '@ecos-studio/shared'
import { computed } from 'vue'
import { ui } from '@/i18n/messages'
import { parseUnifiedSourceDiff } from '@/components/project-sources/projectSourcesModel'

const props = defineProps<{
  preview: DesktopRtlStudioPreviewDraftResult
  busy: boolean
  overwriteCount: number
}>()
const confirmed = defineModel<boolean>('confirmed', { required: true })
const sync = defineModel<boolean>('sync', { required: true })
const plan = computed(() => props.preview.eccTomlPreview)
const status = computed(() => ({
  create: ui('新增'),
  overwrite: ui('将覆盖'),
  unchanged: ui('无变化'),
}))
</script>
<template>
  <section class="changes">
    <strong>{{ ui('文件变更与差异预览') }}</strong>
    <details v-for="file in preview.filePreviews" :key="file.path">
      <summary>
        <span class="badge" :class="file.status">{{ status[file.status] }}</span>
        <code data-user-content>{{ file.path }}</code>
        <span class="counts">+{{ file.addedLines }} / -{{ file.removedLines }}</span>
      </summary>
      <pre
        v-if="file.unifiedDiff"
        data-user-content
      ><code v-for="(line,i) in parseUnifiedSourceDiff(file.unifiedDiff)" :key="i" :class="line.kind">{{line.text}}</code></pre>
    </details>
    <label v-if="overwriteCount" class="ai-choice">
      <input
        type="checkbox"
        name="confirmOverwrite"
        v-model="confirmed"
        :disabled="busy"
      />
      {{
        ui(
          '确认覆盖以上 {0} 个已有文件（写入前校验 SHA-256，失败自动回滚）',
          overwriteCount,
        )
      }}
    </label>
    <template v-if="plan?.exists">
      <label class="ai-choice">
        <input type="checkbox" name="syncEccToml" v-model="sync" :disabled="busy" />
        {{ ui('同步更新 ecc.toml（design.top 与 design.rtl）') }}
      </label>
      <div v-if="sync" class="ai-note">
        <div>
          design.top ·
          <code data-user-content
            >{{ plan.currentTopModule || '—' }} → {{ plan.nextTopModule }}</code
          >
        </div>
        <div>
          design.rtl · <code data-user-content>{{ plan.nextRtlFiles.join(', ') }}</code>
        </div>
        <div v-if="plan.addedRtlFiles.length">
          {{ ui('新增') }} ·
          <code data-user-content>{{ plan.addedRtlFiles.join(', ') }}</code>
        </div>
        <div v-if="plan.noClock !== undefined">
          flow.no_clock · {{ plan.noClock }} · design.clock_port ·
          <code data-user-content>{{ plan.clockPort || '—' }}</code>
        </div>
      </div>
    </template>
  </section>
</template>
<style scoped>
.changes {
  display: grid;
  gap: 9px;
  min-width: 0;
  grid-template-columns: minmax(0, 1fr);
  overflow-wrap: anywhere;
}
details {
  border: 1px solid var(--border-color);
  border-radius: 6px;
}
summary {
  padding: 8px;
  cursor: pointer;
}
.badge {
  display: inline-block;
  border-radius: 4px;
  background: var(--accent-soft);
  padding: 2px 6px;
  margin-right: 8px;
}
.counts {
  float: right;
  font-variant-numeric: tabular-nums;
}
.overwrite,
.removed {
  color: var(--error-color);
}
.create,
.added {
  color: var(--success-color);
}
pre {
  overflow: auto;
  max-height: 260px;
  background: var(--bg-primary);
  padding: 8px;
  margin: 0;
}
pre code {
  display: block;
}
.hunk {
  color: var(--accent-color);
}
</style>
