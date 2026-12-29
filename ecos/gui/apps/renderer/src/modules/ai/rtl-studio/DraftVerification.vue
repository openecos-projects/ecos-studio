<script setup lang="ts">
import { computed } from 'vue'
import { ui, runtimeText } from '@/i18n/messages'
import type { DesktopRtlStudioDraft } from '@ecos-studio/shared'
import type { RtlStudioSimulationDiagnostics } from '@ecos/ai-core'
const props = defineProps<{
  draft: DesktopRtlStudioDraft
  edited: boolean
  ready: boolean
  diagnostics: RtlStudioSimulationDiagnostics | null
}>()
const verified = computed(() => {
  const { verificationPassed, fastcheck, simulation } = props.draft
  return (
    !props.edited &&
    (verificationPassed ??
      (fastcheck.available &&
        fastcheck.executed &&
        fastcheck.passed &&
        simulation.available &&
        simulation.simulatorAvailable &&
        simulation.passed))
  )
})
const attempts = computed(() => (props.edited ? [] : (props.draft.attempts ?? [])))
const phases = computed(() => ({
  initial: ui('初次生成'),
  mpc66_repair: ui('MPC66 接口修复'),
  fastcheck_repair: ui('Fastcheck 修复'),
  simulation_repair: ui('仿真修复'),
}))
</script>
<template>
  <section class="verification">
    <p class="ai-note">
      {{
        ui(
          'Fastcheck 仅覆盖语法/静态检查，当前仿真为 AI 自生成 Testbench 的基础冒烟验证，不等同于独立功能签核；ECC 综合仅验证可综合性，物理可实现性需通过布局布线与物理签核确认，功能正确性需独立验证。',
        )
      }}
    </p>
    <p v-if="!ready" role="alert">
      {{ ui('草案结构或接口契约检查未通过，请先修复顶层模块或 MPC66 接口后再写入。') }}
    </p>
    <p v-else-if="!verified" class="notice">
      {{
        ui(
          '当前草案尚未通过全部自动自检（Fastcheck 或仿真未通过/未运行）。仍可写入保存以便人工审查，但请先完成独立功能验证后再推进流片。',
        )
      }}
    </p>
    <p
      v-else-if="!draft.simulation.simulatorAvailable || !draft.simulation.available"
      role="status"
    >
      {{ ui('自动静态检查通过（未运行仿真，功能正确性需独立验证）。') }}
    </p>
    <p v-else role="status">{{ ui('自动自检通过（冒烟 PASS，非独立功能签核）。') }}</p>
    <details v-if="attempts.length > 1 || attempts.some((a) => a.note)">
      <summary>{{ ui('生成与修复记录') }} · {{ attempts.length }}</summary>
      <ol>
        <li v-for="a in attempts" :key="a.round">
          {{ phases[a.phase] }} ·
          <template v-if="a.note">{{ runtimeText(a.note) }}</template>
          <template v-else
            >Fastcheck · {{ a.fastcheckPassed ? ui('通过') : ui('未通过或未运行') }} ·
            {{ ui('仿真') }} ·
            {{
              !a.simulationRan
                ? ui('未运行')
                : a.simulationPassed
                  ? ui('通过')
                  : ui('未通过')
            }}</template
          >
        </li>
      </ol>
    </details>
    <details
      class="ai-sim-details"
      v-if="
        diagnostics && (diagnostics.xzSignals.length || diagnostics.tailEvents.length)
      "
    >
      <summary>
        {{ ui('仿真诊断与关键信号跳变摘要') }}
        <strong v-if="diagnostics.xzSignals.length">{{ ui('检测到 X/Z 不定态') }}</strong>
      </summary>
      <p v-if="diagnostics.xzSignals.length">
        {{ ui('X/Z 信号：')
        }}<code data-user-content>{{ diagnostics.xzSignals.join(', ') }}</code>
      </p>
      <table v-if="diagnostics.tailEvents.length">
        <thead>
          <tr>
            <th>{{ ui('时间') }}</th>
            <th>{{ ui('信号变化') }}</th>
          </tr>
        </thead>
        <tbody data-user-content>
          <tr v-for="event in diagnostics.tailEvents" :key="event.time">
            <td>{{ event.time }}</td>
            <td>
              <code v-for="(value, name) in event.changes" :key="name"
                >{{ name }}={{ value }}
              </code>
            </td>
          </tr>
        </tbody>
      </table>
    </details>
  </section>
</template>
<style scoped>
.verification {
  display: grid;
  gap: 8px;
}
p {
  margin: 0;
}
.notice,
[role='status'],
[role='alert'] {
  border-left: 3px solid var(--accent-color);
  padding: 8px 10px;
  background: var(--accent-soft);
}
[role='status'] {
  border-color: var(--success-color);
}
[role='alert'],
strong {
  color: var(--error-color);
  border-color: currentColor;
}
summary {
  cursor: pointer;
}
th,
td {
  text-align: left;
  padding: 4px 8px;
  overflow-wrap: anywhere;
}
</style>
