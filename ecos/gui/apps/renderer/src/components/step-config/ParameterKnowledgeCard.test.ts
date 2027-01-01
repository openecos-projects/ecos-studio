// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import { nextTick } from 'vue'
import { useI18n } from '@/i18n'
import ParameterKnowledgeCard from './ParameterKnowledgeCard.vue'
import { resolveParameterKnowledge } from './parameterKnowledge'

afterEach(() => useI18n().setLocale('en'))

it('expands the audited domain and emits reference and interaction actions', async () => {
  const card = resolveParameterKnowledge('place.target_density')!
  const wrapper = mount(ParameterKnowledgeCard, { props: { card } })
  const toggle = wrapper.get('[aria-expanded]')
  expect(toggle.attributes('aria-expanded')).toBe('false')
  await toggle.trigger('click')
  expect(toggle.attributes('aria-expanded')).toBe('true')
  expect(wrapper.get('section').attributes('id')).toBe(toggle.attributes('aria-controls'))
  expect(wrapper.text()).toContain('Source-audited')
  expect(wrapper.text()).toContain('PlaceOpt')
  expect(wrapper.text()).toContain('[0.1, 1] ratio')
  expect(wrapper.text()).toContain(card.mechanism)
  expect(wrapper.text()).toContain(card.effectivenessConditions[0])
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '0.8')!
    .trigger('click')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === 'place.cell_padding_x')!
    .trigger('click')
  expect(wrapper.emitted('applyValue')).toEqual([[0.8]])
  expect(wrapper.emitted('navigateKnob')).toEqual([['place.cell_padding_x']])
  await toggle.trigger('click')
  expect(wrapper.find('section').exists()).toBe(false)
})

it('shows localized knowledge and keeps reference values static while readonly', async () => {
  const wrapper = mount(ParameterKnowledgeCard, {
    props: { card: resolveParameterKnowledge('floorplan.aspect_ratio')!, readonly: true },
  })
  await wrapper.get('button').trigger('click')
  useI18n().setLocale('zh-CN')
  await nextTick()
  expect(wrapper.text()).toContain('已审核源码')
  expect(wrapper.text()).toContain('iFP')
  expect(wrapper.text()).toContain('核心区尺寸')
  expect(wrapper.findAll('button[disabled]').length).toBeGreaterThan(0)
})

it('passes PlaceOpt site counts through unchanged and translates the mechanism', async () => {
  const wrapper = mount(ParameterKnowledgeCard, {
    props: { card: resolveParameterKnowledge('place.cell_padding_sites')! },
  })
  await wrapper.get('[aria-expanded]').trigger('click')
  await wrapper
    .findAll('button')
    .find((button) => button.text() === '4')!
    .trigger('click')
  expect(wrapper.emitted('applyValue')).toEqual([[4]])
  useI18n().setLocale('zh-CN')
  await nextTick()
  expect(wrapper.text()).toContain('PlaceOpt 在布局')
})

it.each([190, null])(
  'only applies site-based references with a site width (%s)',
  async (siteWidthDbu) => {
    const wrapper = mount(ParameterKnowledgeCard, {
      props: { card: resolveParameterKnowledge('place.cell_padding_x')!, siteWidthDbu },
    })
    await wrapper.get('[aria-expanded]').trigger('click')
    const chip = wrapper
      .findAll('button')
      .find((button) => button.text().startsWith('4 sites'))!
    expect(chip.text()).toBe(siteWidthDbu ? '4 sites (760 DBU)' : '4 sites')
    await chip.trigger('click')
    if (siteWidthDbu) expect(wrapper.emitted('applyValue')).toEqual([[760]])
    else {
      expect(chip.attributes('disabled')).toBeDefined()
      expect(wrapper.text()).toContain('requires the site width in DBU')
      expect(wrapper.emitted('applyValue')).toBeUndefined()
    }
  },
)
