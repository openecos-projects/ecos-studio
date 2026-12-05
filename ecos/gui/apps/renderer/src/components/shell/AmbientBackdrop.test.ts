// @vitest-environment happy-dom

import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import AmbientBackdrop from './AmbientBackdrop.vue'

it('keeps the decorative backdrop out of the accessibility tree', () => {
  const wrapper = mount(AmbientBackdrop)

  expect(wrapper.attributes('aria-hidden')).toBe('true')
  expect(wrapper.get('svg').attributes('focusable')).toBe('false')
})

it('references a separate grain filter for each backdrop instance', () => {
  const wrapper = mount(
    defineComponent({
      render: () => h('div', [h(AmbientBackdrop), h(AmbientBackdrop)]),
    }),
  )
  const backdrops = wrapper.findAllComponents(AmbientBackdrop)
  const filterIds = backdrops.map((backdrop) => {
    const id = backdrop.get('filter').attributes('id')
    expect(id).toBeTruthy()
    expect(backdrop.get('rect').attributes('filter')).toBe(`url(#${id})`)
    return id
  })

  expect(new Set(filterIds).size).toBe(2)
})
