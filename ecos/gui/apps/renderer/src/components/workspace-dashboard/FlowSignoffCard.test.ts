// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { ref } from 'vue'
import { useI18n } from '@/i18n'
import { describe, expect, it, vi } from 'vitest'

const review = vi.hoisted(() => vi.fn())
vi.mock('@/composables/useWorkspace', () => ({
  useWorkspace: () => ({
    currentProject: ref({ path: '/work/demo' }),
    workspaceSession: ref({ state: 'active', workspaceId: 'demo', workspaceRevision: 1 }),
    showToast: vi.fn(),
  }),
}))
vi.mock('@/composables/useSignoffPackageExport', () => ({
  useSignoffPackageExport: () => ({
    signoffPackageReview: ref({
      visible: false,
      loading: false,
      error: '',
      result: null,
    }),
    exportSignoffPackage: review,
    closeSignoffPackageReview: vi.fn(),
    refreshSignoffPackageReview: vi.fn(),
    confirmSignoffPackageExport: vi.fn(),
  }),
}))
import FlowSignoffCard from './FlowSignoffCard.vue'

describe('Signoff delivery milestone', () => {
  it('uses the existing review/export workflow, never a synthetic runtime step', async () => {
    const wrapper = mount(FlowSignoffCard, {
      props: { eligible: false },
      global: { stubs: { SignoffPackageReviewDialog: true } },
    })
    expect(wrapper.get('button').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('not a runtime step')
    await wrapper.setProps({ eligible: true })
    await wrapper.get('button').trigger('click')
    expect(review).toHaveBeenCalledOnce()
    wrapper.unmount()
  })

  it('applies diagram coordinates to the card rather than its separate review dialog', () => {
    const wrapper = mount(FlowSignoffCard, {
      props: { eligible: false },
      attrs: { class: 'positioned-step', style: { left: '200px', top: '400px' } },
      global: { stubs: { SignoffPackageReviewDialog: true } },
    })
    const card = wrapper.get('article')
    expect(card.classes()).toContain('positioned-step')
    expect(card.attributes('style')).toContain('left: 200px')
    expect(card.attributes('style')).toContain('top: 400px')
    wrapper.unmount()
  })

  it('shows compact verification status and opens inline review in either state', async () => {
    const wrapper = mount(FlowSignoffCard, {
      props: { eligible: false, inlineReview: true },
      global: { stubs: { SignoffPackageReviewDialog: true } },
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
    global: { stubs: { SignoffPackageReviewDialog: true } },
  })
  try {
    expect(wrapper.get('article').attributes('aria-label')).toBe('签核交付里程碑')
    expect(wrapper.get('header').text()).toBe('签核')
    expect(wrapper.get('strong').text()).toBe('等待验证完成')
    expect(wrapper.get('p').text()).toBe('交付审查节点，非运行步骤')
    expect(wrapper.get('button').text()).toBe('审查与导出')
    await wrapper.setProps({ eligible: true })
    expect(wrapper.get('strong').text()).toBe('可进行签核审查')
  } finally {
    wrapper.unmount()
    setLocale(previous)
  }
})
