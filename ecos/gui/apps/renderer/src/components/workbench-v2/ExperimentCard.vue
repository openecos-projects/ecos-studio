<script setup lang="ts">
import { stepTitleFor } from '@/i18n/steps'
import { ui } from '@/i18n/messages'

import { computed, ref, watch } from 'vue'
import { persistedStepName, type ExperimentReadiness } from '@ecos-studio/shared'
import WorkspaceSlimCard from './WorkspaceSlimCard.vue'
import { formatBytes } from '../storage/storageModel'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { sdcClockPeriods, type PreRunConfiguration } from './preRunChecks'

const props = defineProps<{
  handle: string
  config?: PreRunConfiguration
  range?: { fromStep?: string; toStep?: string; resume?: boolean }
}>()
const { label } = useWorkbenchI18n()
const data = ref<ExperimentReadiness>()
const loading = ref(true)
const freed = ref<number>()
const refresh = ref(0)
function cleaned(bytes: number) {
  freed.value = bytes
  refresh.value++
}
defineExpose({ loading })
watch(
  [() => props.handle, refresh],
  async ([handle], previous, cleanup) => {
    if (previous?.[0] !== handle) freed.value = undefined
    let current = true
    // Cover a lost IPC reply as well as the main process deadline.
    const timer = setTimeout(() => {
      current = false
      loading.value = false
    }, 15000)
    cleanup(() => {
      clearTimeout(timer)
      current = false
    })
    data.value = undefined
    loading.value = true
    try {
      const info = await getDesktopApi().workspace.experimentReadiness(handle)
      if (current) data.value = info
    } catch {
      // An older bridge or a missing snapshot must never imply readiness.
    } finally {
      clearTimeout(timer)
      if (current) loading.value = false
    }
  },
  { immediate: true },
)
const gib = (bytes: number | null) =>
  bytes === null ? '—' : (bytes / 2 ** 30).toFixed(1)
const large = computed(
  () =>
    Math.max(data.value?.gateEquivalents ?? 0, data.value?.cells ?? 0) > 15000 ||
    (data.value?.gateEquivalents == null &&
      (data.value?.largeDesignHint ||
        /picorv32|tpu/i.test(props.config?.topModule ?? ''))),
)
const limits = computed(() => (large.value ? [16, 20] : [4, 5]))
const low = computed(
  () =>
    data.value &&
    (data.value.freeRamBytes < limits.value[0] * 2 ** 30 ||
      (data.value.freeDiskBytes ?? 0) < limits.value[1] * 2 ** 30),
)
const scope = computed(() => {
  const steps = data.value?.activeSteps ?? []
  const start = props.range?.fromStep
    ? persistedStepName(props.range.fromStep)
    : props.range?.resume || props.range?.toStep
      ? data.value?.resumeStep
      : undefined
  const end = props.range?.toStep && persistedStepName(props.range.toStep)
  const from = start ? steps.indexOf(start) : 0
  const to = end ? steps.indexOf(end) : steps.length - 1
  return from < 0 || to < from ? [] : steps.slice(from, to + 1)
})
const missingChecks = computed(() => [
  ...new Set([
    ...(data.value?.missingChecks ?? []),
    ...['sta', 'drc', 'lvs', 'lec', 'post_route_lec', 'antenna_check', 'emir'].filter(
      (id) => !scope.value.includes(id),
    ),
  ]),
])
const constraints = computed(() => {
  const sdc = (props.config?.sdcText ?? '').replace(/#.*$/gm, '')
  return [
    ['create_clock', sdcClockPeriods(sdc, props.config?.clock).length > 0],
    ['set_input_delay', /(?:^|;)\s*set_input_delay\s/m.test(sdc)],
    ['set_output_delay', /(?:^|;)\s*set_output_delay\s/m.test(sdc)],
  ]
    .map(([name, seen]) => name + (seen ? ' ✓' : ' —'))
    .join(' · ')
})
const macro = computed(() => {
  if (data.value?.fixedFrame)
    return label('Fixed MPC frame · hard macros disabled', '固定框架禁用硬宏')
  if (!data.value?.hardMacros && !props.config?.manualMacroGate)
    return label(
      'No hard macros detected. Verify library support.',
      '未检测到硬宏，请核对库支持。',
    )
  if (!data.value?.activeSteps.includes('macro_placement'))
    return label(
      'Hard macros without macro placement. Verify prior placement.',
      '存在硬宏，流程缺少摆宏步骤，请核对已有位置。',
    )
  const unsupported = scope.value.filter((step) =>
    ['placement', 'cts', 'routing', 'sta', 'power_analysis', 'emir'].includes(step),
  )
  if (unsupported.length)
    return (
      label(
        'Check hard macro library compatibility before running',
        '请先核对硬宏库与以下步骤的兼容性',
      ) +
      ' · ' +
      unsupported.join(', ')
    )
  return label(
    'Hard macros require matching LEF and Liberty. Verify placement before routing.',
    '硬宏需要匹配的 LEF 和 Liberty，布线前需确认摆放。',
  )
})
</script>

<template>
  <section
    class="tech-card wb-card wb-stack accounts"
    :aria-label="label('Run summary', '开跑前三笔账')"
  >
    <p v-if="freed !== undefined" role="status" class="wb-good">
      {{ label('Freed', '已释放') }} {{ formatBytes(freed) }}
    </p>
    <p v-if="loading" role="status">
      {{ label('Checking local resources…', '正在检查本机资源…') }}
    </p>
    <p v-else-if="!data" class="wb-warn" role="alert">
      {{
        label(
          'Readiness unavailable. Check tools, flow and constraints before continuing.',
          '无法读取运行条件，请先核对工具、流程与约束。',
        )
      }}
      <button type="button" class="wb-button" @click="refresh++">
        {{ label('Retry', '重试') }}
      </button>
    </p>
    <template v-else>
      <div>
        <strong>{{ label('Local resources', '① 算力与容量账') }}</strong>
        <p>
          {{ data.cores }} CPU · {{ label('Free RAM', '可用内存') }}
          {{ gib(data.freeRamBytes) }} GiB · {{ label('Free disk', '磁盘可用') }}
          {{ gib(data.freeDiskBytes) }} GiB
        </p>
        <p>
          {{ data.gateEquivalents ?? '—' }} GE · {{ data.cells ?? '—' }}
          {{ ui('cells ·') }} {{ label('Suggested RAM / disk', '建议内存 / 磁盘') }} ≥
          {{ limits[0] }} / {{ limits[1] }} GiB
        </p>
        <p v-if="large || low" class="wb-warn">
          {{
            large
              ? label(
                  'Large design risk (>15k GE or cells).',
                  '大规模设计风险（>15k GE 或单元）。',
                )
              : ''
          }}
          {{
            low
              ? label('Check capacity before routing.', '布线前请检查资源余量。')
              : label('Monitor peak memory.', '请监控内存峰值。')
          }}
        </p>
        <WorkspaceSlimCard
          :key="handle"
          :handle="handle"
          :data="data"
          @cleaned="cleaned"
        />
        <p :class="{ 'wb-warn': data.ecc !== 'ready' || data.pdk !== 'ready' }">
          {{ label('Offline', '离线') }} · ECC {{ data.ecc }} · PDK {{ data.pdk }}
        </p>
      </div>
      <div class="wb-divider">
        <strong>{{ label('Flow and constraints', '② 流程与边界账') }}</strong>
        <p>
          {{ range?.resume ? label('Resume', '继续') : '' }}
          {{ stepTitleFor(scope[0] ?? '—') }} → {{ stepTitleFor(scope.at(-1) ?? '—') }} ·
          {{ scope.length }} {{ label('steps', '步') }}
        </p>
        <p :class="{ 'wb-warn': data.skippedSteps.length }">
          skip_steps · {{ data.skippedSteps.map(stepTitleFor).join(', ') || '—' }}
        </p>
        <p :class="{ 'wb-warn': data.hardMacros || config?.manualMacroGate }">
          {{ macro }}
        </p>
        <p>SDC · {{ constraints }}</p>
        <small>{{
          label(
            '✓ command detected · — not verified. Port coverage requires review.',
            '✓ 检测到命令 · — 未验证。端口覆盖需复核。',
          )
        }}</small>
      </div>
      <div>
        <strong>{{ label('Evidence limits', '③ 成本与签核账') }}</strong>
        <p class="wb-warn">
          EMIR ·
          {{
            !scope.includes('emir')
              ? label('excluded', '未运行')
              : data.emir === 'synthetic'
                ? label('synthetic technology', '合成工艺数据')
                : data.emir === 'exploratory'
                  ? label('exploratory only', '仅供探索')
                  : data.emir === 'reported'
                    ? label('reported, outside signoff', '有报告，非签核')
                    : label(
                        'technology unverified, possibly synthetic',
                        '工艺未验证，可能为合成数据',
                      )
          }}
        </p>
        <p>
          {{ label('Outside this run', '本次未覆盖') }} ·
          {{ missingChecks.join(', ') || '—' }}
        </p>
        <p>
          {{
            label(
              'Area estimates are for planning. Skipped checks and synthetic EMIR provide no foundry signoff evidence.',
              '面积估算仅供规划。跳过的检查与合成 EMIR 均不能作为晶圆厂签核依据。',
            )
          }}
        </p>
      </div>
    </template>
  </section>
</template>
<style scoped>
.accounts {
  font-size: 13px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.accounts p {
  margin: 2px 0;
}
.accounts .wb-divider {
  border-block: 1px solid var(--border-color);
  padding-block: 8px;
}
</style>
