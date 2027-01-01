// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import FlowStepCard from './FlowStepCard.vue'
import source from './FlowStepCard.vue?raw'
import type { DashboardFlowStep } from './flowDashboardData'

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

describe('flow step card blocked styling', () => {
  it.each([
    ['queued', false],
    ['skipped', false],
    ['running', true],
    ['succeeded', true],
    ['warning', true],
    ['failed', true],
  ] as const)('gates blocked card styling for %s steps', (status, expected) => {
    const wrapper = mount(FlowStepCard, { props: { step: flowStep(status) } })

    expect(wrapper.find('.check-blocked').exists()).toBe(expected && status !== 'running')
    expect(wrapper.attributes('data-check-state')).toBe('blocked')
    wrapper.unmount()
  })

  it('updates the checklist indicator when execution finishes', async () => {
    const step = flowStep('queued')
    const wrapper = mount(FlowStepCard, { props: { step } })

    expect(wrapper.find('.check-blocked').exists()).toBe(false)

    await wrapper.setProps({ step: { ...step, status: 'succeeded' } })
    expect(wrapper.find('.check-blocked').exists()).toBe(true)

    await wrapper.setProps({
      step: { ...step, status: 'succeeded', checkState: 'passed' },
    })
    expect(wrapper.find('.check-blocked').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('compact workspace flow cards', () => {
  it('keeps the step selector and exposes the whole card as the Inspector control', async () => {
    const step = flowStep('succeeded')
    const wrapper = mount(FlowStepCard, {
      props: {
        step,
        selected: true,
      },
    })
    const card = wrapper.get('.flow-step-card--compact')
    expect(card.classes()).toContain('is-selected')
    expect(card.attributes()).toMatchObject({
      'data-step': 'place',
      'data-status': 'succeeded',
      'data-check-state': 'blocked',
      'aria-pressed': 'true',
      role: 'button',
      tabindex: '0',
    })
    expect(card.find('button, footer').exists()).toBe(false)
    expect(card.text()).not.toMatch(/Reports|Log|Configure|Fork/)
    await card.get('header').trigger('click')
    await card.trigger('keydown', { key: 'Enter' })
    await card.trigger('keydown', { key: ' ' })
    expect(wrapper.emitted('details')).toEqual([[step], [step], [step]])
    wrapper.unmount()
  })

  it('shows live telemetry, progress and a decorative scan on a running card', async () => {
    const step = flowStep('running')
    const wrapper = mount(FlowStepCard, { props: { step } })
    expect(wrapper.attributes('aria-label')).toBe('Placement · Running')
    expect(wrapper.get('.step-running-badge').text()).toBe('LIVE')
    expect(wrapper.get('.step-visual .step-scanline').attributes('aria-hidden')).toBe(
      'true',
    )
    expect(wrapper.get('.step-duration').text()).toBe('00:00')
    expect(wrapper.get('.step-runtime-bar').classes()).toContain('is-sweeping')
    await wrapper.setProps({
      liveElapsed: '01:42',
      liveStageHint: 'Iter 17',
      subflowRatio: 1 / 3,
    })
    expect(wrapper.get('.step-duration').text()).toBe('01:42')
    expect(wrapper.get('.step-memory').attributes('title')).toBe('Iter 17')
    expect(wrapper.get('.step-memory').text()).toBe('Iter 17')
    expect(wrapper.get('.step-runtime-bar.is-running span').attributes('style')).toBe(
      'width: 33%;',
    )
    await wrapper.setProps({ step: { ...step, peakMemoryMb: 100 }, subflowRatio: 1 })
    expect(wrapper.get('.step-memory').text()).toBe('100 MB')
    expect(wrapper.get('.step-runtime-bar').classes()).toContain('is-sweeping')
    await wrapper.setProps({ step: { ...step, status: 'succeeded' } })
    expect(
      wrapper
        .find('.step-scanline, .step-running-badge, .step-runtime-bar.is-running')
        .exists(),
    ).toBe(false)
    wrapper.unmount()
  })

  it('disables each running animation under reduced motion', () => {
    const reduced = source.split('@media (prefers-reduced-motion: reduce)')[1]
    for (const selector of [
      "[data-status='running']",
      "[data-status='running']::before",
      '.step-radar-dot::after',
      '.step-scanline',
      '.is-sweeping::after',
      'span::after',
    ]) {
      expect(reduced.split('animation: none')[0]).toContain(selector)
    }
    expect(reduced).toMatch(/\.is-sweeping\s*\{\s*background: var\(--accent-color\)/)
  })

  it.each([
    ['succeeded', 'Succeeded', 'ri-checkbox-circle-fill'],
    ['failed', 'Failed', 'ri-close-circle-fill'],
    ['warning', 'Completed with warnings', 'ri-error-warning-fill'],
    ['skipped', 'Skipped', 'ri-skip-forward-fill'],
    ['queued', 'Queued', 'ri-time-line'],
  ] as const)(
    'shows %s status as a header icon and accessible label',
    (status, label, icon) => {
      const step = flowStep(status)
      const wrapper = mount(FlowStepCard, { props: { step } })
      const header = wrapper.get('header')
      const statusIcon = header.get(`.${icon}.is-${status}`)
      expect(header.attributes('title')).toBe('Placement')
      expect(header.element.textContent?.trim()).toBe('Placement')
      expect(statusIcon.attributes()).toMatchObject({
        title: label,
        'aria-hidden': 'true',
      })
      expect(statusIcon.classes()).not.toContain('animate-spin')
      expect(wrapper.attributes('aria-label')).toBe(`Placement · ${label}`)
      expect(wrapper.text()).not.toContain(label)
      const visual = wrapper.get('.step-visual > .step-visual-box')
      expect(visual.text()).toBe('')
      expect(
        visual.get('.step-visual-placeholder.ri-cpu-line').attributes('aria-hidden'),
      ).toBe('true')
      expect(wrapper.findAll(`.${icon}.is-${status}`)).toHaveLength(1)
      wrapper.unmount()
    },
  )

  it.each(['warning', 'blocked'] as const)(
    'keeps the header text intact with a %s checklist icon',
    async (checkState) => {
      const step = { ...flowStep('succeeded'), checkState }
      const wrapper = mount(FlowStepCard, { props: { step } })
      const header = wrapper.get('header')
      const indicators = header.get('.step-header-icons')
      const icon = checkState === 'blocked' ? 'ri-error-warning-fill' : 'ri-alert-fill'
      const indicator = indicators.get(
        `.step-check-indicator.step-check-dot.${icon}.check-${checkState}`,
      )
      expect(indicator.attributes('title')).toBe(`Checklist: ${checkState}`)
      expect(indicator.attributes('aria-hidden')).toBe('true')
      expect(indicators.find('.ri-checkbox-circle-fill.is-succeeded').exists()).toBe(true)
      expect(header.element.textContent?.trim()).toBe('Placement')
      await wrapper.setProps({ step: { ...step, status: 'running' } })
      expect(header.find('.step-check-indicator').exists()).toBe(false)
      await wrapper.setProps({ step: { ...step, status: 'failed' } })
      expect(header.find('.step-check-indicator').exists()).toBe(true)
      wrapper.unmount()
    },
  )

  it.each([
    ['00:00:42', 512, '00:00:42', '512 MB'],
    ['00:00:42', 5837, '00:00:42', '5.7 GB'],
    ['', null, '--', '--'],
  ] as const)(
    'shows runtime %s and peak memory %s in separate rows beside the visual',
    (runtime, peakMemoryMb, timeText, memoryText) => {
      const step = { ...flowStep('succeeded'), runtime, peakMemoryMb }
      const wrapper = mount(FlowStepCard, { props: { step } })
      const body = wrapper.get('header + .step-compact-body')
      const telemetry = body.get(':scope > .step-visual + .step-status-bar')
      const [runtimeRow, memoryRow] = telemetry.findAll(':scope > .step-metric')
      expect(runtimeRow.get('.ri-time-line').attributes('aria-hidden')).toBe('true')
      expect(memoryRow.get('.ri-database-2-line').attributes('aria-hidden')).toBe('true')
      const duration = runtimeRow.get('.step-duration')
      const memory = memoryRow.get('.step-memory')
      expect(duration.text()).toBe(timeText)
      expect(duration.attributes('title')).toBe('Time')
      expect(memory.text()).toBe(memoryText)
      expect(memory.attributes('title')).toBe('Peak')
      wrapper.unmount()
    },
  )

  it('lays out a square preview beside vertically stacked metrics', () => {
    expect(source).toMatch(/\.step-compact-body \{[^}]*display: flex;/)
    expect(source).toMatch(/\.step-status-bar \{[^}]*flex-direction: column;/)
    expect(source).toMatch(/\.step-visual \{[^}]*width: 68px;[^}]*height: 68px;/)
    expect(source).toMatch(/\.step-thumb-frame \{[^}]*aspect-ratio: 1 \/ 1;/)
    expect(source).toMatch(
      /\.step-thumb-frame img \{[^}]*object-fit: contain;[^}]*transform: scale\(1\.13\);/,
    )
  })

  it('shows a layout image, geometry indicator, or macro placement source as available', async () => {
    const thumbnail = {
      id: 'place-layout',
      step: 'place',
      label: 'Place Layout',
      kind: 'layout' as const,
      url: 'blob:place',
      hasGeometry: true,
      availability: 'available' as const,
      reason: null,
    }
    const step = flowStep('queued')
    const wrapper = mount(FlowStepCard, {
      props: { step: { ...step, thumbnail } },
    })
    expect(
      wrapper.get('.step-visual > .step-thumb-frame img').attributes(),
    ).toMatchObject({
      src: 'blob:place',
      alt: 'Placement layout',
    })
    expect(wrapper.find('.step-check-dot').exists()).toBe(false)
    await wrapper.setProps({ step: { ...step, thumbnail: { ...thumbnail, url: null } } })
    expect(wrapper.get('.step-visual > .step-visual-box').text()).toBe('Layout')
    expect(wrapper.get('.step-visual').attributes('title')).toBe(
      'Open Placement in Chip Viewer',
    )
    await wrapper.setProps({ step: { ...step, macroPlacementSource: thumbnail } })
    expect(wrapper.get('.step-visual > .step-visual-box').text()).toBe('Place macros')
    wrapper.unmount()
  })

  it.each([
    ['Synthesis', 'RTL → Netlist', 'ri-git-branch-line'],
    ['Preplace', 'Pre-Place Opt', 'ri-speed-up-line'],
    ['lec', 'Logic Equiv.', 'ri-equal-line'],
    ['EMIR', 'IR / EM', 'ri-flashlight-line'],
    ['Harden', 'GDS / Signoff', 'ri-shield-check-line'],
    ['Signoff', 'GDS / Signoff', 'ri-shield-check-line'],
  ])('shows a semantic preview for %s', (id, text, icon) => {
    const wrapper = mount(FlowStepCard, {
      props: { step: { ...flowStep('queued'), id, label: id } },
    })
    const visual = wrapper.get('.step-visual > .step-visual-box .step-visual-semantic')
    expect(visual.text()).toBe(text)
    expect(visual.get(`.${icon}`).attributes('aria-hidden')).toBe('true')
    expect(wrapper.get('header').text()).toBe(
      id === 'Preplace' ? 'Pre-placement' : id === 'lec' ? 'LEC' : id,
    )
    wrapper.unmount()
  })

  it.each(['preFloorplan', 'place', 'route', 'postRouteLec'])(
    'keeps the layout placeholder for %s',
    (id) => {
      const wrapper = mount(FlowStepCard, {
        props: { step: { ...flowStep('queued'), id } },
      })
      expect(wrapper.find('.step-visual-placeholder').exists()).toBe(true)
    },
  )

  it('fills the bottom runtime bar proportionately when telemetry exists', async () => {
    const wrapper = mount(FlowStepCard, {
      props: { step: flowStep('succeeded'), runtimeRatio: 0.426 },
    })
    expect(
      wrapper.get('.step-compact-body + .step-runtime-bar span').attributes('style'),
    ).toBe('width: 43%;')
    await wrapper.setProps({ runtimeRatio: 0 })
    expect(wrapper.find('.step-runtime-bar span').exists()).toBe(false)
    wrapper.unmount()
  })
})
