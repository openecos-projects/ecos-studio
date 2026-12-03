// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FlowStepCard from './FlowStepCard.vue'
import source from './FlowStepCard.vue?raw'
import type { DashboardFlowStep } from './flowDashboardData'

const blockedSelector = source
  .match(/\.flow-step-card\[data-check-state='blocked'\][^{]+/)![0]
  .replace(/\s+/g, ' ')
  .trim()

function flowStep(status: DashboardFlowStep['status']): DashboardFlowStep {
  return {
    id: 'place',
    path: 'place',
    label: 'Place',
    status,
    runtime: '',
    peakMemoryMb: null,
    checklist: [],
    checkState: 'blocked',
    thumbnail: null,
    macroPlacementSource: null,
  }
}

describe('flow step cards', () => {
  const step: DashboardFlowStep = {
    ...flowStep('succeeded'),
    runtime: '00:00:42',
    peakMemoryMb: 512,
    checkState: 'unavailable',
  }

  it('displays resources and opens details for exactly the selected step', async () => {
    const wrapper = mount(FlowStepCard, { props: { step } })
    expect(wrapper.text()).toContain('00:00:42')
    expect(wrapper.text()).toContain('512 MB')
    expect(wrapper.get('.check-unavailable').text()).toBe('No checks')
    for (const [label, event] of [
      ['Place checklist details: No checks', 'checklist'],
      ['Succeeded — run Place', 'run'],
    ]) {
      await wrapper.get(`button[aria-label="${label}"]`).trigger('click')
      expect(wrapper.emitted(event)).toEqual([[step]])
    }
    expect(wrapper.find('button.step-layout').exists()).toBe(false)
    wrapper.unmount()
  })

  it('disables running steps and never substitutes zero for missing resource data', () => {
    const wrapper = mount(FlowStepCard, {
      props: { step: { ...step, status: 'running', runtime: '', peakMemoryMb: null } },
    })
    expect(wrapper.get('button.step-state').attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toContain('--')
    expect(wrapper.text()).not.toContain('0 MB')
    wrapper.unmount()
  })

  it.each(['queued', 'running', 'succeeded', 'warning', 'failed', 'skipped'] as const)(
    'renders the %s status rail',
    (status) => {
      const wrapper = mount(FlowStepCard, { props: { step: { ...step, status } } })
      expect(wrapper.get('.step-status-rail').classes()).toContain(`is-${status}`)
      wrapper.unmount()
    },
  )

  it('shows the tool across all zoom tiers when its name is present', async () => {
    const wrapper = mount(FlowStepCard, {
      props: { step: { ...step, tool: 'openroad' } },
    })
    expect(wrapper.get('.step-tool-pill').text()).toBe('openroad')
    await wrapper.setProps({ zoomTier: 'compact' })
    expect(wrapper.get('.step-tool-pill').text()).toBe('openroad')
    await wrapper.setProps({ zoomTier: 'standard' })
    expect(wrapper.get('.step-tool-pill').text()).toBe('openroad')
    await wrapper.setProps({ step: { ...step, tool: '  ' } })
    expect(wrapper.find('.step-tool-pill').exists()).toBe(false)
    wrapper.unmount()
  })

  it.each([
    [42, 84, '50%'],
    [1, 100, '4%'],
    [120, 100, '100%'],
    [0, 84, undefined],
    [null, 84, undefined],
    [42, undefined, undefined],
  ] as const)(
    'shows a runtime of %s out of %s seconds as %s',
    (runtimeSeconds, maxRuntimeSeconds, width) => {
      const wrapper = mount(FlowStepCard, {
        props: { step: { ...step, runtimeSeconds }, maxRuntimeSeconds },
      })
      if (width) {
        expect(wrapper.get<HTMLElement>('.step-runtime-fill').element.style.width).toBe(
          width,
        )
      } else {
        expect(wrapper.find('.step-runtime-bar').exists()).toBe(false)
      }
      wrapper.unmount()
    },
  )

  it.each([
    ['PNR', true, ['is-category-pnr']],
    ['CHECKER', false, ['is-category-checker']],
    ['CHECKER', true, ['is-category-checker', 'is-advisory']],
    [undefined, false, []],
  ] as const)(
    'styles category %s with advisory set to %s',
    (category, advisory, expected) => {
      const wrapper = mount(FlowStepCard, {
        props: { step: { ...step, category }, advisory },
      })
      expect(
        wrapper
          .classes()
          .filter((name) => name.startsWith('is-category-') || name === 'is-advisory'),
      ).toEqual(expected)
      wrapper.unmount()
    },
  )

  it('opens a checker snapshot without requiring a preview image', async () => {
    const checker: DashboardFlowStep = {
      ...step,
      id: 'powerAnalysis',
      path: 'powerAnalysis',
      label: 'Power',
      thumbnail: {
        id: 'power-geometry',
        kind: 'layout',
        label: 'Power Layout',
        step: 'powerAnalysis',
        url: null,
        hasGeometry: true,
        availability: 'available',
        reason: null,
      },
    }
    const wrapper = mount(FlowStepCard, { props: { step: checker } })
    const button = wrapper.get('button.step-layout')
    expect(button.attributes('disabled')).toBeUndefined()
    expect(button.text()).toContain('Open layout')
    expect(button.find('img').exists()).toBe(false)
    await button.trigger('click')
    expect(wrapper.emitted('layout')).toEqual([[checker]])
    wrapper.unmount()
  })
  it('offers macro placement from preFloorplan geometry before the step has output', async () => {
    const source = {
      id: 'preFloorplan-image',
      kind: 'layout' as const,
      label: 'Pre Floorplan Layout',
      step: 'preFloorplan',
      url: 'blob:preFloorplan',
      hasGeometry: true,
      availability: 'available' as const,
      reason: null,
    }
    const macroStep: DashboardFlowStep = {
      ...flowStep('queued'),
      id: 'macroPlacement',
      path: 'macroPlacement',
      label: 'Macro Placement',
      thumbnail: null,
      macroPlacementSource: source,
    }
    const wrapper = mount(FlowStepCard, { props: { step: macroStep } })

    const layoutButton = wrapper.get('button.step-layout')
    expect(layoutButton.attributes('disabled')).toBeUndefined()
    expect(layoutButton.text()).toContain('Place macros')
    expect(layoutButton.attributes('title')).toBe(
      'Open the preFloorplan layout to place macros',
    )

    await layoutButton.trigger('click')
    expect(wrapper.emitted('layout')).toEqual([[macroStep]])
    wrapper.unmount()
  })
})

describe('flow step card blocked styling', () => {
  it.each([
    ['queued', false],
    ['skipped', false],
    ['running', false],
    ['succeeded', true],
    ['warning', true],
    ['failed', true],
  ] as const)('gates blocked card styling for %s steps', (status, expected) => {
    const wrapper = mount(FlowStepCard, { props: { step: flowStep(status) } })

    expect(wrapper.element.matches(blockedSelector)).toBe(expected)
    expect(wrapper.attributes('data-check-state')).toBe('blocked')
    expect(wrapper.get('.check-blocked').text()).toBe('Blocked')
    wrapper.unmount()
  })

  it('updates styling when execution starts while preserving checklist actions', async () => {
    const step = flowStep('queued')
    const wrapper = mount(FlowStepCard, { props: { step } })

    expect(wrapper.element.matches(blockedSelector)).toBe(false)
    await wrapper
      .get('button[aria-label="Place checklist details: Blocked"]')
      .trigger('click')
    expect(wrapper.emitted('checklist')).toEqual([[step]])

    await wrapper.setProps({ step: { ...step, status: 'succeeded' } })
    expect(wrapper.element.matches(blockedSelector)).toBe(true)

    await wrapper.setProps({
      step: { ...step, status: 'succeeded', checkState: 'passed' },
    })
    expect(wrapper.element.matches(blockedSelector)).toBe(false)
    wrapper.unmount()
  })
})
