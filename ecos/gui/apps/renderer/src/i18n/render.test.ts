// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { courseLabs } from '../../../courseLabs'
import {
  AiDemoGallery,
  AiProposalGuardBanner,
  AiJobTrackerCard,
  AiRtlIntakeReport,
} from '@ecos/ai-ui'
import { SafeEvidenceFallback } from '@ecos/error-ui'
import AutopilotLaunch from '@/modules/ai/autopilot/AutopilotLaunch.vue'
import SimpleRtlIntakeForm from '@/modules/ai/intake/SimpleRtlIntakeForm.vue'
import ProjectCompareHistoryPanel from '@/components/project-hub/ProjectCompareHistoryPanel.vue'
import {
  estimatePhysicalImplementation,
  analyzePostSynthTiming,
  type EccAreaMeasurementV1,
  type EccTimingMeasurementV1,
} from '@ecos/ai-core'
import areaFixture from '../../../../packages/ai-core/src/__tests__/area.json'
import timingFixture from '../../../../packages/ai-core/src/__tests__/timing.json'
import AreaReport from '@/views/area/AreaReport.vue'
import TimingResults from '@/views/area/TimingResults.vue'
import { translateText } from './messages'
import { installDomTranslator } from './dom'
import { useI18n } from './index'

vi.mock('@/composables/useWorkspace', () => ({ useWorkspace: () => ({}) }))
vi.mock('@/composables/useFlowRunner', () => ({ useFlowRunner: () => ({}) }))
vi.mock('vue-router', () => ({ useRouter: () => ({}) }))
const { setLocale } = useI18n()
enableAutoUnmount(afterEach)
let stop: (() => void) | undefined
afterEach(() => {
  stop?.()
  setLocale('en')
  localStorage.clear()
})
function visible() {
  return [
    document.body.textContent,
    ...Array.from(document.querySelectorAll('*')).flatMap((element) =>
      ['aria-label', 'placeholder', 'title', 'alt'].map((attr) =>
        element.getAttribute(attr),
      ),
    ),
  ].join(' ')
}
it('switches project comparison, intake and the AI Autopilot launch form with mirrored options in place', async () => {
  const attachTo = document.body
  mount(ProjectCompareHistoryPanel, { attachTo, props: { workspaces: [] } })
  mount(SimpleRtlIntakeForm, { attachTo })
  mount(AutopilotLaunch, {
    attachTo,
    props: { projectRoot: '/demo', workspaceId: 'main', busy: false },
  })
  stop = installDomTranslator()
  const first = visible()
  expect(first).not.toMatch(/\p{Script=Han}/u)
  expect(first).toContain('Start AI Autopilot')
  expect(first).toContain('New workspace')
  expect(first).toContain('Select RTL files')
  setLocale('zh-CN')
  await nextTick()
  expect(visible()).toContain('新建工作区')
  expect(visible()).toContain('选择 RTL 文件')
  expect(visible()).toContain('启动 AI')
  expect(visible()).toContain('设计目标')
  setLocale('en')
  await nextTick()
  expect(visible()).toBe(first)
})
it('translates live mirrored job and error cards without changing identifiers, evidence or events', async () => {
  stop = installDomTranslator()
  const attachTo = document.body
  mount(AiProposalGuardBanner, { attachTo })
  const jobs = mount(AiJobTrackerCard, {
    attachTo,
    props: {
      jobs: [
        {
          jobId: 'id',
          title: 'demo',
          status: 'running',
          canCancel: true,
          completedSteps: 2,
          totalSteps: 5,
          elapsedSec: 8,
        },
      ],
    },
  })
  mount(SafeEvidenceFallback, {
    attachTo,
    props: { evidence: { type: 'detail', value: 'Save' } },
  })
  await vi.waitFor(() => expect(visible()).not.toMatch(/\p{Script=Han}/u))
  expect(jobs.text()).toContain('2 / 5 steps')
  expect(jobs.text()).toContain('Elapsed 8 s')
  const cancel = jobs.findAll('button').at(-1)!
  await cancel.trigger('click')
  expect(jobs.emitted('cancel')).toEqual([['id']])
  setLocale('zh-CN')
  await nextTick()
  expect(visible()).toContain('只读结构化证据')
  expect(document.querySelector('dd')?.textContent).toBe('Save')
  expect(cancel.text()).toBe('取消任务')
  setLocale('en')
  expect(cancel.text()).toBe('Cancel task')
})

it('translates built-in and course gallery copy, retaining template IDs and original files', async () => {
  const templates = [...BUILTIN_DEMO_TEMPLATES, ...courseLabs]
  const gallery = mount(AiDemoGallery, {
    attachTo: document.body,
    props: { templates },
  })
  stop = installDomTranslator()
  const first = visible()
  expect(first).not.toMatch(/\p{Script=Han}/u)
  expect(first).toContain('UART transmit lab')
  expect(first).toContain('MPC66 Tapeout')
  expect(first).toContain('1 RTL file')
  const last = gallery.findAll('article').at(-1)!
  await last.get('footer button').trigger('click')
  expect(gallery.emitted('launchAutopilot')?.[0]).toEqual([templates.at(-1)])
  setLocale('zh-CN')
  expect(visible()).toContain('UART 发送实验')
  expect(visible()).toContain('MPC66 投片')
  setLocale('en')
  expect(visible()).toBe(first)
})

const smallModuleWarning =
  '小模块（映射标准单元面积 < 1500 µm²）的边界、Tap、Endcap 和布线固定开销占比高于中型模块，实际 Die 面积可能达到映射面积的约 3 倍或更高。ICS55 9T gcd 签核 Core 约为映射面积的 3×，仅供参考。'

it('renders the full ICS55 area warning, risk evidence and template advice in both locales', async () => {
  const measurement = areaFixture as EccAreaMeasurementV1
  const physicalEstimate = estimatePhysicalImplementation({
    measurement,
    targetProfile: 'mpw',
  })
  expect(physicalEstimate.warnings).toContain(smallModuleWarning)
  const translated = translateText(smallModuleWarning, 'en')
  expect(translated).toContain('For small modules')
  expect(translated).toContain('ICS55 9T gcd core area at signoff was about 3×')
  expect(translated).not.toMatch(/\p{Script=Han}/u)
  const report = mount(AreaReport, {
    attachTo: document.body,
    props: {
      stale: false,
      estimate: {
        measurement,
        physicalEstimate,
        snapshotId: 'snapshot',
        fit: {
          profile: 'mpw',
          pricingMode: 'area_only',
          blockingReasons: ['MPW 要求宽、高均不小于 1000 µm，面积不小于 1.0 mm²。'],
          advisories: ['请核实封装引脚映射和 IO 环容量。'],
          disclaimer:
            '本结果仅为离线面积规划预估，不构成流片签核保证或正式报价。最终面积以 Signoff 版图为准，正式金额以 ECOS Factory 审单报价为准。',
        },
      },
    },
  })
  stop = installDomTranslator()
  const first = visible()
  expect(first).not.toMatch(/\p{Script=Han}/u)
  expect(report.get('p.warning').text()).toBe(translated)
  expect(first).toContain('High fanout')
  expect(first).toContain('I/O ring capacity')
  expect(first).toContain('official quote')
  setLocale('zh-CN')
  await nextTick()
  expect(report.get('p.warning').text()).toBe(smallModuleWarning)
  expect(visible()).toContain('请核实封装引脚映射和 IO 环容量。')
  setLocale('en')
  await nextTick()
  expect(visible()).toBe(first)
})

it('translates the assembled STA disclaimer, warnings and RTL recommendations', () => {
  const measurement = {
    ...timingFixture,
    warnings: ['Post-Synth STA 超时，已保留综合实测面积和宏单元统计。'],
  } as EccTimingMeasurementV1
  const record = {
    measurement,
    mode: 'timing',
    snapshotId: 'snapshot',
    physicalEstimate: null,
    fit: null,
    timingAnalysis: analyzePostSynthTiming({ measurement }),
  } as const
  mount(TimingResults, {
    attachTo: document.body,
    props: { record, busy: false, stale: false },
  })
  stop = installDomTranslator()
  expect(visible()).not.toMatch(/\p{Script=Han}/u)
  expect(visible()).toContain('Post-Synth STA timed out')
  expect(visible()).toContain('post-route parasitic extraction')
})

it('translates nested MPC66 validation issues and preserves port widths', () => {
  const report = buildPhasedIntakeReport({
    files: [
      { path: 'top.sv', content: 'module chip(input clock, input reset); endmodule' },
    ],
    mpcContract: 'mpc66_v1',
  })
  mount(AiRtlIntakeReport, { attachTo: document.body, props: { report } })
  stop = installDomTranslator()
  expect(visible()).not.toMatch(/\p{Script=Han}/u)
  expect(visible()).toContain('MPC66 check failed')
  expect(visible()).toContain('"io_in" (input [65:0])')
})
