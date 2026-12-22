// @vitest-environment happy-dom
import { BUILTIN_DEMO_TEMPLATES } from '@ecos/ai-core/demos'
import { courseLabs } from '../../../../../courseLabs'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SHELL_ACTIONS_KEY } from '@/shell/shellActions'
import { activeEntry } from './desktopAiActions'
import DesktopStartHub from './DesktopStartHub.vue'

afterEach(() => {
  activeEntry.value = undefined
  localStorage.clear()
})
it('opens desktop entries and delegates the expert action to the shell wizard', async () => {
  const openNewBackendWizard = vi.fn()
  const hub = mount(DesktopStartHub, {
    global: { provide: { [SHELL_ACTIONS_KEY]: { openNewBackendWizard } } },
  })
  expect(hub.text()).toContain('自动识别顶层与时钟，一键创建工作区并进入 ECC 后端流片')
  expect(hub.text()).toContain(
    `浏览 ${BUILTIN_DEMO_TEMPLATES.length + courseLabs.length} 个示范用例`,
  )
  expect(hub.text()).not.toMatch(/上传|额度|下单/)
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
