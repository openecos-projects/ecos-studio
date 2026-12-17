// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { compileStyle, parse } from 'vue/compiler-sfc'
import WorkspaceWorkbench from './WorkspaceWorkbench.vue'
import workbenchSource from './WorkspaceWorkbench.vue?raw'
import logSource from './FlowLogPanel.vue?raw'

describe('WorkspaceWorkbench layout', () => {
  it('preserves the log minimum height in the right panel', () => {
    const style = document.createElement('style')
    style.textContent = [
      [logSource, 'data-v-log-test', 'FlowLogPanel.vue'],
      [workbenchSource, 'data-v-workbench-test', 'WorkspaceWorkbench.vue'],
    ]
      .map(
        ([source, id, filename]) =>
          compileStyle({
            source: parse(source).descriptor.styles[0].content,
            id,
            filename,
            scoped: true,
          }).code,
      )
      .join('\n')
    const container = document.createElement('div')
    container.innerHTML = `
      <div class="workspace-workbench-right" data-v-workbench-test>
        <section class="flow-log-panel" data-v-workbench-test data-v-log-test></section>
      </div>
    `
    document.head.append(style)
    document.body.append(container)
    try {
      const log = container.querySelector('.flow-log-panel')!

      expect(getComputedStyle(log).minHeight).toBe('96px')
      log.classList.add('is-collapsed')
      expect(getComputedStyle(log).minHeight).toBe('34px')
      expect(getComputedStyle(log).flexBasis).toBe('34px')
      log.classList.remove('is-collapsed')
      expect(getComputedStyle(log).minHeight).toBe('96px')
    } finally {
      style.remove()
      container.remove()
    }
  })

  it('renders single-column full-width layout by default without a right-log slot', () => {
    const wrapper = mount(WorkspaceWorkbench, {
      props: { flowTitle: 'Flow', nodes: [] },
      slots: {
        left: '<div class="main-dashboard">Dashboard</div>',
      },
      global: {
        stubs: {
          Splitter: { template: '<div class="splitter-stub"><slot /></div>' },
          SplitterPanel: { template: '<div><slot /></div>' },
          FlowStatusStrip: { template: '<div class="flow-status" />' },
          FlowRunControl: true,
          ReplayControl: true,
        },
      },
    })

    expect(wrapper.find('.main-dashboard').exists()).toBe(true)
    expect(wrapper.find('.workspace-workbench-full').exists()).toBe(true)
    expect(wrapper.find('.splitter-stub').exists()).toBe(false)
    expect(wrapper.find('.flow-status').exists()).toBe(false)
    wrapper.unmount()
  })

  it('renders the split layout with FlowStatusStrip when a right-log slot is provided', () => {
    const wrapper = mount(WorkspaceWorkbench, {
      props: { flowTitle: 'Flow', nodes: [] },
      slots: {
        left: '<div class="main-dashboard">Dashboard</div>',
        'right-log': '<div class="right-log">Log panel</div>',
      },
      global: {
        stubs: {
          Splitter: { template: '<div class="splitter-stub"><slot /></div>' },
          SplitterPanel: { template: '<div><slot /></div>' },
          FlowStatusStrip: {
            template: '<div class="flow-status"><slot name="actions" /></div>',
          },
          FlowRunControl: { template: '<button />' },
          ReplayControl: true,
        },
      },
    })

    expect(wrapper.find('.splitter-stub').exists()).toBe(true)
    expect(wrapper.find('.flow-status').exists()).toBe(true)
    expect(wrapper.find('.right-log').exists()).toBe(true)
    expect(wrapper.find('.workspace-workbench-full').exists()).toBe(false)
    wrapper.unmount()
  })
})
