// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { useI18n } from '@/i18n'
import { describe, expect, it } from 'vitest'

import FlowSignoffCard from './FlowSignoffCard.vue'

describe('Signoff delivery milestone', () => {
  it('applies diagram coordinates to the card', () => {
    const wrapper = mount(FlowSignoffCard, {
      props: { eligible: false },
      attrs: { class: 'positioned-step', style: { left: '200px', top: '400px' } },
    })
    const card = wrapper.get('article')
    expect(card.classes()).toContain('positioned-step')
    expect(card.attributes('style')).toContain('left: 200px')
    expect(card.attributes('style')).toContain('top: 400px')
    wrapper.unmount()
  })

  it('shows compact verification status and opens inline review in either state', async () => {
    const wrapper = mount(FlowSignoffCard, {
      props: { eligible: false },
    })
    const card = wrapper.get('.flow-signoff-card--compact')
    expect(card.attributes('aria-label')).toBe('Signoff delivery milestone')
    expect(card.get('header').text()).toBe('Signoff')
    expect(card.get('header .ri-shield-check-fill').attributes('aria-hidden')).toBe(
      'true',
    )
    expect(card.get('strong').text()).toBe('Waiting for verification')
    expect(card.find('p').exists()).toBe(false)
    const button = card.get('button')
    expect(button.text()).toBe('Review & export')
    await button.trigger('click')
    await wrapper.setProps({ eligible: true })
    expect(card.classes()).toContain('is-eligible')
    expect(card.get('strong').text()).toBe('Ready for review')
    await button.trigger('click')
    expect(wrapper.emitted('review')).toEqual([[], []])
    wrapper.unmount()
  })
})

it('localizes the delivery milestone and both review states in Chinese', async () => {
  const { locale, setLocale } = useI18n()
  const previous = locale.value
  setLocale('zh-CN')
  const wrapper = mount(FlowSignoffCard, {
    props: { eligible: false },
  })
  try {
    expect(wrapper.get('article').attributes('aria-label')).toBe('签核交付里程碑')
    expect(wrapper.get('header').text()).toBe('签核')
    expect(wrapper.get('strong').text()).toBe('等待验证完成')
    expect(wrapper.get('button').text()).toBe('审查与导出')
    await wrapper.setProps({ eligible: true })
    expect(wrapper.get('strong').text()).toBe('可进行签核审查')
  } finally {
    wrapper.unmount()
    setLocale(previous)
  }
})
