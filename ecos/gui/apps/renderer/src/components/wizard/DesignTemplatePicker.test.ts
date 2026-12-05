// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { useI18n } from '@/i18n'
import DesignTemplatePicker from './DesignTemplatePicker.vue'

afterEach(() => useI18n().setLocale('en'))

describe('DesignTemplatePicker', () => {
  it('offers the three local starters in a collapsed strip', () => {
    const wrapper = mount(DesignTemplatePicker)
    expect(wrapper.get('details').attributes('open')).toBeUndefined()
    expect(
      wrapper.findAll('button[aria-pressed]').map((button) => button.text()),
    ).toEqual(['GCD · 100 MHz', 'UART TX · 100 MHz', 'ALU RegFile · 125 MHz'])
    expect(wrapper.get('button[aria-pressed="true"]').text()).toBe('GCD · 100 MHz')
    wrapper.unmount()
  })

  it('emits only the selected template when Use Template is pressed', async () => {
    const wrapper = mount(DesignTemplatePicker)
    const [, uart] = wrapper.findAll('button[aria-pressed]')
    await uart.trigger('click')
    expect(wrapper.emitted('use-template')).toBeUndefined()
    expect(uart.attributes('aria-pressed')).toBe('true')
    await wrapper.get('button:not([aria-pressed])').trigger('click')
    expect(wrapper.emitted('use-template')).toEqual([['uart_tx']])
    wrapper.unmount()
  })

  it('disables actions during writes and exposes localized feedback', async () => {
    useI18n().setLocale('zh-CN')
    const wrapper = mount(DesignTemplatePicker, { props: { busy: true } })
    expect(wrapper.get('summary').text()).toBe('本地设计模板')
    expect(wrapper.get('button:not([aria-pressed])').text()).toBe('正在写入模板…')
    expect(wrapper.findAll('button:disabled')).toHaveLength(4)
    await wrapper.get('button:not([aria-pressed])').trigger('click')
    expect(wrapper.emitted('use-template')).toBeUndefined()

    await wrapper.setProps({ busy: false, error: '目录不可写' })
    expect(wrapper.get('button:not([aria-pressed])').text()).toBe('使用模板')
    expect(wrapper.get('[role="alert"]').text()).toBe('目录不可写')
    await wrapper.setProps({ error: '', status: '已写入文件' })
    expect(wrapper.get('[role="status"]').text()).toBe('已写入文件')
    wrapper.unmount()
  })
})
