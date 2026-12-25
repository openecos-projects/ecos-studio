// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { nextTick } from 'vue'
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { courseLabs } from '../../../courseLabs'
import { AiDemoGallery, AiProposalGuardBanner, AiJobTrackerCard } from '@ecos/ai-ui'
import { SafeEvidenceFallback } from '@ecos/error-ui'
import AutopilotLaunch from '@/modules/ai/autopilot/AutopilotLaunch.vue'
import SimpleRtlIntakeForm from '@/modules/ai/intake/SimpleRtlIntakeForm.vue'
import ProjectCompareHistoryPanel from '@/components/project-hub/ProjectCompareHistoryPanel.vue'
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
