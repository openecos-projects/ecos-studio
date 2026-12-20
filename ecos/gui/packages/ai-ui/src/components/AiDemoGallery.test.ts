// @vitest-environment happy-dom
import { enableAutoUnmount, mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { BUILTIN_DEMO_TEMPLATES, getBuiltinDemoTemplate } from '@ecos/ai-core/demos'
import { AiDemoGallery } from '../index'

enableAutoUnmount(afterEach)

function button(gallery: VueWrapper, label: string) {
  const match = gallery.findAll('button').find((item) => item.text() === label)
  if (!match) throw new Error('Missing button ' + label)
  return match
}

describe('AiDemoGallery', () => {
  it('shows all projects in order, with specs and collapsed previews', () => {
    const gallery = mount(AiDemoGallery)
    const cards = gallery.findAll('article')
    expect(cards.map((card) => card.get('h3').text())).toEqual(
      BUILTIN_DEMO_TEMPLATES.map((demo) => demo.name),
    )
    expect(cards[0].text()).toContain('快速入门 · 入门')
    expect(cards[0].text()).toContain('100 MHz')
    expect(cards[1].text()).toContain('MPC66 五端口')
    expect(gallery.text()).toContain('3 个 RTL 文件')
    expect(gallery.text()).toContain('无时钟')
    expect(gallery.text()).toContain('含硬核 Macro')
    expect(gallery.findAll('[aria-expanded="false"]')).toHaveLength(7)
    expect(gallery.find('[role="tablist"]').exists()).toBe(false)
    expect(gallery.text()).not.toContain('AI RTL Studio')
  })

  it('shows course goals and coverage only on annotated templates', () => {
    const demo = BUILTIN_DEMO_TEMPLATES[0]
    const lab = {
      ...demo,
      id: 'lab',
      educationalGoal: '验证自检结果',
      expectedEndStep: 'synthesis',
      skippedChecks: ['STA', 'EMIR'],
    }
    const gallery = mount(AiDemoGallery, { props: { templates: [demo, lab] } })
    const [standard, course] = gallery.findAll('article')
    expect(standard.text()).not.toContain('课程实验')
    expect(course.get('[title="验证自检结果"]').text()).toBe('课程实验')
    expect(course.text()).toContain('目标终点 synthesis')
    expect(course.text()).toContain('跳过或未覆盖 STA、EMIR · 不代表签核')
  })

  it('filters by every category and restores the curated order', async () => {
    const gallery = mount(AiDemoGallery)
    const groups = [
      ['快速入门', ['gcd']],
      ['MPC66 投片', ['mpc66_blink', 'mpc66_tiny_soc']],
      ['外设与调参', ['uart_tx', 'alu_regfile']],
      ['无时钟组合', ['comb_alu_no_clock']],
      ['硬核摆宏', ['dual_pll_ctrl']],
      ['全部', BUILTIN_DEMO_TEMPLATES.map((demo) => demo.id)],
    ] as const
    for (const [label, ids] of groups) {
      await button(gallery, label).trigger('click')
      expect(gallery.get('[aria-pressed="true"]').text()).toBe(label)
      expect(gallery.findAll('h3').map((heading) => heading.text())).toEqual(
        ids.map((id) => getBuiltinDemoTemplate(id)?.name),
      )
    }
  })

  it('switches RTL, testbench and configuration tabs independently per card', async () => {
    const gallery = mount(AiDemoGallery, { attachTo: document.body })
    const [gcd, blink] = gallery.findAll('article')
    await gcd.get('[aria-expanded]').trigger('click')
    await blink.get('[aria-expanded]').trigger('click')
    const files = getBuiltinDemoTemplate('mpc66_blink')!.files
    const tabs = blink.findAll('[role="tab"]')
    expect(tabs.map((tab) => tab.text())).toEqual([
      'rtl/mpc66_blink.v',
      'tb_mpc66_blink.v',
      'filelist.f',
      'macro.json',
    ])
    for (const [index, tab] of tabs.entries()) {
      await tab.trigger('click')
      expect(tab.attributes('aria-selected')).toBe('true')
      const panel = blink.get('[role="tabpanel"]')
      expect(panel.attributes('aria-labelledby')).toBe(tab.attributes('id'))
      expect(panel.element.textContent).toBe(files[index].content)
    }
    await tabs[3].trigger('keydown', { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabs[0].element)
    expect(tabs[0].attributes('tabindex')).toBe('0')
    await tabs[0].trigger('keydown', { key: 'End' })
    expect(document.activeElement).toBe(tabs[3].element)
    expect(gcd.get('[aria-selected="true"]').text()).toBe('rtl/gcd.v')
    await blink.get('[aria-expanded]').trigger('click')
    expect(blink.find('pre').exists()).toBe(false)
    expect(gcd.get('pre').text()).toContain('module gcd')
  })

  it('emits the selected project for both actions and opens the optional studio link', async () => {
    const gallery = mount(AiDemoGallery, { props: { showRtlStudioLink: true } })
    await button(gallery, '硬核摆宏').trigger('click')
    await button(gallery, '创建并启动 Autopilot').trigger('click')
    await button(gallery, '创建并进入 Workspace').trigger('click')
    await button(
      gallery,
      '想用自然语言从零生成或试用离线小模板？打开 AI RTL Studio',
    ).trigger('click')
    const demo = getBuiltinDemoTemplate('dual_pll_ctrl')
    expect(gallery.emitted('launchAutopilot')).toEqual([[demo]])
    expect(gallery.emitted('createWorkspace')).toEqual([[demo]])
    expect(gallery.emitted('openRtlStudio')).toEqual([[]])
  })

  it('supports a custom catalog, an empty category and workspace-only mode', async () => {
    const custom = { ...BUILTIN_DEMO_TEMPLATES[0], id: 'custom', name: '自定义 GCD' }
    const gallery = mount(AiDemoGallery, {
      props: { templates: [custom], showAutopilotAction: false },
    })
    expect(gallery.text()).not.toContain('Autopilot')
    await button(gallery, 'MPC66 投片').trigger('click')
    expect(gallery.find('article').exists()).toBe(false)
    expect(gallery.get('[role="status"]').text()).toContain('暂无示例')
    await button(gallery, '快速入门').trigger('click')
    expect(gallery.get('h3').text()).toBe(custom.name)
    await button(gallery, '创建并进入 Workspace').trigger('click')
    expect(gallery.emitted('createWorkspace')).toEqual([[custom]])
  })

  it('locks actions globally or for one project while keeping previews available', async () => {
    const gallery = mount(AiDemoGallery, {
      props: { busy: true, busyTemplateId: 'gcd', showRtlStudioLink: true },
    })
    const [gcd, blink] = gallery.findAll('article')
    expect(gcd.attributes('aria-busy')).toBe('true')
    expect(gcd.get('[role="status"]').text()).toContain('GCD')
    expect(blink.attributes('aria-busy')).toBe('false')
    const actions = gallery.findAll('footer button, button.studio')
    expect(actions).toHaveLength(15)
    for (const action of actions) {
      expect(action.attributes('disabled')).toBeDefined()
      await action.trigger('click')
    }
    expect(gallery.emitted('launchAutopilot')).toBeUndefined()
    expect(gallery.emitted('createWorkspace')).toBeUndefined()
    expect(gallery.emitted('openRtlStudio')).toBeUndefined()
    await gcd.get('[aria-expanded]').trigger('click')
    expect(gcd.find('pre').exists()).toBe(true)
    await gallery.setProps({ busy: false })
    expect(gcd.findAll('footer button:disabled')).toHaveLength(2)
    expect(blink.findAll('footer button:disabled')).toHaveLength(0)
    await gallery.setProps({ busyTemplateId: null })
    expect(gallery.find('button:disabled').exists()).toBe(false)
  })
})
