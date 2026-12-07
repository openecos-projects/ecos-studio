// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { compileStyle, parse } from 'vue/compiler-sfc'
import WorkspaceWorkbench from './WorkspaceWorkbench.vue'
import logSource from './FlowLogPanel.vue?raw'

describe('WorkspaceWorkbench', () => {
  it('preserves the log minimum height when expanded or collapsed', () => {
    const style = document.createElement('style')
    style.textContent = compileStyle({
      source: parse(logSource).descriptor.styles[0].content,
      id: 'data-v-log-test',
      filename: 'FlowLogPanel.vue',
      scoped: true,
    }).code
    const log = document.createElement('section')
    log.className = 'flow-log-panel'
    log.setAttribute('data-v-log-test', '')
    document.head.append(style)
    document.body.append(log)
    try {
      expect(getComputedStyle(log).minHeight).toBe('96px')
      log.classList.add('is-collapsed')
      expect(getComputedStyle(log).minHeight).toBe('34px')
      expect(getComputedStyle(log).flexBasis).toBe('34px')
      log.classList.remove('is-collapsed')
      expect(getComputedStyle(log).minHeight).toBe('96px')
    } finally {
      style.remove()
      log.remove()
    }
  })

  it('uses the full workbench for the left slot in dashboard mode', async () => {
    const wrapper = mount(WorkspaceWorkbench, {
      props: { flowTitle: 'Flow', nodes: [], fullWidth: true },
      slots: {
        'right-log': '<div class="log">Flow log</div>',
        left: '<div class="dashboard">Dashboard</div>',
      },
      global: {
        stubs: {
          Splitter: { template: '<div class="splitter"><slot /></div>' },
          SplitterPanel: { template: '<div><slot /></div>' },
          FlowStatusStrip: { template: '<div class="flow-status" />' },
          FlowRunControl: true,
          ReplayControl: true,
        },
      },
    })
    expect(wrapper.get('.workspace-workbench-full .dashboard').text()).toBe('Dashboard')
    expect(wrapper.find('.splitter').exists()).toBe(false)
    expect(wrapper.find('.log').exists()).toBe(false)
    await wrapper.setProps({ fullWidth: false })
    expect(wrapper.get('.splitter .dashboard').text()).toBe('Dashboard')
    expect(wrapper.find('.flow-status').exists()).toBe(true)
    expect(wrapper.find('.log').exists()).toBe(true)
    wrapper.unmount()
  })
})
