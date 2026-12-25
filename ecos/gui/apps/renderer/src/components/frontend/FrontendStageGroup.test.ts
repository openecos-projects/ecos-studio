// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { shallowRef } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { describe, expect, it } from 'vitest'
import FrontendStageGroup from './FrontendStageGroup.vue'
import {
  checkOutcome,
  prepareBadges,
  reviewBadges,
  sectionBadgesKey,
  sectionLink,
  stageSections,
} from './frontendSections'

async function open(path = 'review') {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/workspace/:step', component: { template: '<div/>' } }],
  })
  await router.push('/workspace/' + path + '?project=demo')
  const badges = shallowRef({ timing: { label: 'Partial', tone: 'warn' } })
  const w = mount(FrontendStageGroup, {
    props: { stage: { path, label: path }, active: true, failed: false },
    global: { plugins: [router], provide: { [sectionBadgesKey]: badges } },
    slots: { default: '<span>Parent</span>' },
  })
  return { router, w }
}

describe('Frontend step sections', () => {
  it('keeps sections under their real stage and preserves unrelated query fields', async () => {
    const { router, w } = await open()
    expect(w.findAll('a')).toHaveLength(9)
    await w.get('button').trigger('click')
    expect(w.get('button').attributes('aria-expanded')).toBe('false')
    await w.setProps({ failed: true })
    expect(w.get('button').attributes('aria-expanded')).toBe('true')
    const item = w.get('[data-section=timing]')
    expect(item.text()).toContain('Partial')
    await item.trigger('click')
    await flushPromises()
    expect(router.currentRoute.value.fullPath).toBe(
      '/workspace/review?project=demo&feSection=timing',
    )
    expect(item.classes()).toContain('selected')
    expect(item.attributes('aria-current')).toBe('page')
    expect(w.findAll('a[aria-current="page"]')).toHaveLength(1)
    expect(item.get('small').classes()).toContain('warn')
    expect(sectionLink('prepare', router.currentRoute.value.query)).toEqual({
      path: '/workspace/prepare',
      query: { project: 'demo' },
    })
  })
  it('uses four Prepare sections and leaves other steps alone', async () => {
    const { w } = await open('prepare')
    expect(w.findAll('a').map((i) => i.attributes('data-section'))).toEqual([
      'configuration',
      'inputs',
      'contracts',
      'runtime',
    ])
    const lint = await open('lint')
    expect(lint.w.text()).toBe('Parent')
    expect(lint.w.find('button').exists()).toBe(false)
    expect(stageSections('sim')).toEqual([])
  })
  it('does not infer an interface pass from missing or unrecognized checks', () => {
    expect(prepareBadges(1, 1, [], 1).contracts.label).toBe('Unknown')
    expect(prepareBadges(1, 1, ['module_only', 'unknown'], 1).contracts.label).toBe(
      'Unknown',
    )
    expect(prepareBadges(1, 1, ['OK', 'missing'], 1).contracts.tone).toBe('bad')
    expect(prepareBadges(1, 0, ['OK'], 1).inputs.label).toBe('0 files')
  })
  it('keeps ClockCross findings separate and does not promote incomplete evidence', () => {
    const scope = {
      checks: {
        clockcross: { status: 'violations' },
        timing: { status: 'partial' },
        power: { status: 'not_requested' },
      },
      outcomes: {
        clockcross: 'violations',
        timing: 'partial',
        power: 'not_requested',
        equivalence: 'passed',
      },
    }
    const issue = {
      title: 'crossing',
      detail: '',
      category: 'rdc',
      severity: 'error' as const,
    }
    const results = reviewBadges(
      scope,
      [issue, { ...issue, category: 'cdc', waived: true }],
      [],
    )
    expect(results.rdc.label).toBe('1 error')
    expect(results.cdc.tone).toBe('muted')
    expect(results.timing.label).toBe('Partial')
    expect(results.power.label).toBe('Not requested')
    expect(results.equivalence.label).toBe('Unknown')
    expect(checkOutcome(scope, 'missing')).toBe('unknown')
    scope.outcomes.clockcross = 'unavailable'
    expect(reviewBadges(scope, [], []).cdc.label).toBe('Unavailable')
  })
})
