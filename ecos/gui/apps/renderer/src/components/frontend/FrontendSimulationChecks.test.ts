// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it } from 'vitest'
import FrontendSimulationChecks from './FrontendSimulationChecks.vue'

function rtl(stimulus?: Record<string, unknown>) {
  return mount(FrontendSimulationChecks, {
    props: { genericRtl: true, report: { stimulus }, cases: [] },
  }).text()
}

it('distinguishes input sampling from a checked output', () => {
  const sampled = rtl({
    samples: 256,
    input_check: 'passed',
    reference_check: 'not_performed',
    reference: 'off',
  })
  expect(sampled).toContain('Inputs Passed')
  expect(sampled).toContain('Output comparison Not performed')
  expect(sampled).not.toContain('0 mismatches')
  expect(rtl({ samples: 0 })).toContain('Output comparison Unknown')
  expect(rtl()).toBe('')
})

it('distinguishes a failed check from a comparison that was never run', () => {
  const wrapper = mount(FrontendSimulationChecks, {
    props: {
      genericRtl: true,
      report: { stimulus: { input_check: 'failed', reference_check: 'not_performed' } },
      cases: [],
    },
  })
  expect(wrapper.get('.failed').text()).toBe('Inputs Failed')
  expect(wrapper.get('.attention').text()).toBe('Output comparison Not performed')
})

it('shows actual comparisons and the first reported difference, including zero values', () => {
  const passed = rtl({
    reference: 'adder',
    reference_check: 'passed',
    scoreboard: { compared: 256, mismatches: 0 },
  })
  expect(passed).toContain('Passed · adder')
  expect(passed).toContain('256 compared · 0 mismatches')
  const failed = rtl({
    reference_check: 'failed',
    scoreboard: {
      compared: 256,
      mismatches: 224,
      first_difference: { sample: 0, signal: 'y', expected: 0, actual: 15 },
    },
  })
  expect(failed).toContain('Output comparison Failed')
  expect(failed).toContain('224 mismatches')
  expect(failed).toContain('sample 0 · y expected 0, got 15')
})

it('counts only enabled differential runs with positive comparisons as verified passes', () => {
  const passed = { enabled: true, status: 'passed', commits: 1391, compared: 1378 }
  const cases = [
    passed,
    { ...passed, enabled: false },
    { ...passed, compared: 0, commits: 0 },
    { ...passed, status: 'failed', compared: 1, commits: 1 },
    { ...passed, compared: undefined },
    undefined,
  ].map((difftest) => ({ metrics: { difftest } }))
  const wrapper = mount(FrontendSimulationChecks, { props: { genericRtl: false, cases } })
  expect(wrapper.text()).toContain('1/6 cases passed')
  expect(wrapper.text()).toContain('1379 instructions compared / 1392 committed')
  expect(wrapper.text()).toContain('counts available for 3/6 cases')
})
