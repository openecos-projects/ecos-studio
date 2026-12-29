// @vitest-environment happy-dom
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { courseLabs } from '../../../../../courseLabs'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import { installDomTranslator } from '@/i18n/dom'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { activeEntry } from './desktopAiActions'
import DesktopStartHub from './DesktopStartHub.vue'

const { setLocale } = useI18n()
let stop: (() => void) | undefined
afterEach(() => {
  stop?.()
  setLocale('en')
  activeEntry.value = undefined
  localStorage.clear()
})
it('opens desktop entries and delegates the expert action to the shell wizard', async () => {
  const openNewBackendWizard = vi.fn()
  const hub = mount(DesktopStartHub, {
    global: { provide: { [SHELL_ACTIONS_KEY]: { openNewBackendWizard } } },
  })
  stop = installDomTranslator(hub.element)
  const initial = hub.text()
  expect(initial).not.toMatch(/\p{Script=Han}/u)
  expect(initial).toContain('static checks and a smoke simulation')
  expect(initial).toContain('55nm physical implementation')
  expect(initial).toContain('Detect the top module and clock')
  setLocale('zh-CN')
  await nextTick()
  expect(hub.text()).toContain('AI 生成可仿真 RTL 草案，自动执行静态检查与冒烟仿真')
  expect(hub.text()).not.toContain('生成可综合 RTL')
  expect(hub.text()).toContain('自动识别顶层与时钟，一键创建工作区并进入 ECC 后端流片')
  expect(hub.text()).toContain(
    `浏览 ${BUILTIN_DEMO_TEMPLATES.length + courseLabs.length} 个示范用例`,
  )
  expect(hub.text()).not.toMatch(/上传|额度|下单/)
  setLocale('en')
  await nextTick()
  expect(hub.text()).toBe(initial)
  for (const [index, id] of ['rtl_studio', 'local_intake', 'local_example'].entries()) {
    await hub.findAll('.choice')[index].trigger('click')
    expect(activeEntry.value?.id).toBe(id)
    activeEntry.value = undefined
  }
  await hub.get('footer button').trigger('click')
  expect(openNewBackendWizard).toHaveBeenCalledOnce()
  hub.unmount()
})
it('persists collapse across dashboard remounts without hiding the disclosure', async () => {
  const hub = mount(DesktopStartHub)
  await hub.get('button[aria-expanded=true]').trigger('click')
  hub.unmount()
  const reopened = mount(DesktopStartHub)
  expect(reopened.findAll('.choice')).toHaveLength(0)
  await reopened.get('button[aria-expanded=false]').trigger('click')
  expect(reopened.findAll('.choice')).toHaveLength(3)
  reopened.unmount()
})
