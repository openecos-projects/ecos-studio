// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import RtlPeek from './RtlPeek.vue'

enableAutoUnmount(afterEach)
const top = { path: '/top/top.sv', line: 2, column: 9, endColumn: 12 }
const child = { path: '/ip/top.sv', line: 1, column: 8, endColumn: 11 }
const documents = [
  { path: top.path, text: 'module demo;\r\n/*📡*/  alu u0();\r\nendmodule' },
  { path: child.path, text: 'module alu;\nendmodule' },
] as const

async function show() {
  const w = mount(RtlPeek, {
    attachTo: document.body,
    props: { mode: 'references', documents, locations: [top, child] },
  })
  await flushPromises()
  return w
}

describe('RTL peek', () => {
  it('highlights UTF-16 ranges, preserves source text and previews before navigating', async () => {
    const w = await show()
    const options = w.findAll('[role=option]')
    expect(document.activeElement).toBe(options[0].element)
    expect(w.get('mark').text()).toBe('alu')
    expect(w.get('.line.active code').text()).toBe('/*📡*/  alu u0();')
    expect(w.get('.line.active .gutter').text()).toBe('2')
    expect(w.get('.path').text()).toBe(top.path)
    await options[1].trigger('click')
    expect(w.get('.path').text()).toBe(child.path)
    expect(w.get('.line.active code').text()).toBe('module alu;')
    expect(w.emitted('navigate')).toBeUndefined()
    await options[1].trigger('dblclick')
    expect(w.emitted('navigate')).toEqual([[child]])
  })

  it('moves focus with arrow keys, opens on Enter and dismisses with Escape', async () => {
    const w = await show()
    const list = w.get('[role=listbox]')
    await list.trigger('keydown', { key: 'ArrowDown' })
    await flushPromises()
    expect(w.get('[aria-selected=true]').element).toBe(document.activeElement)
    expect(w.get('.path').text()).toBe(child.path)
    await list.trigger('keydown', { key: 'Enter' })
    expect(w.emitted('navigate')).toEqual([[child]])
    await list.trigger('keydown', { key: 'Escape' })
    expect(w.emitted('close')).toHaveLength(1)
  })

  it('resets the selection on replacement and never reuses missing source text', async () => {
    const w = await show()
    await w.findAll('[role=option]')[1].trigger('click')
    await w.setProps({ mode: 'definition', locations: [top], documents: [] })
    expect(w.get('.path').text()).toBe(top.path)
    expect(w.find('mark').exists()).toBe(false)
    expect(w.get('[role=status]').text()).toBe('Source text unavailable')
    await w.setProps({ locations: [] })
    expect(w.get('[role=status]').text()).toBe('No locations found')
    expect(w.find('[role=option]').exists()).toBe(false)
  })
})
