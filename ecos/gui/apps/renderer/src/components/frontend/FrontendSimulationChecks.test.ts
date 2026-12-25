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

it('distinguishes disabled comparisons from failures', () => {
  const wrapper = mount(FrontendSimulationChecks, {
    props: { genericRtl: false, cases: [{ metrics: { difftest: { enabled: false } } }] },
  })
  expect(wrapper.text()).toBe('Difftest disabled')
})

it('shows commit coverage and the first mismatch for the selected case', async () => {
  const difftest = {
    enabled: true,
    source: 'rvfi',
    checked: ['pc', 'gpr'],
    unchecked: ['memory'],
    skipped: { boot: 13 },
    commits: 1391,
    compared: 1378,
  }
  const selectedCase = { name: 'add.soc', ok: true, metrics: { difftest } }
  const wrapper = mount(FrontendSimulationChecks, {
    props: { genericRtl: false, cases: [selectedCase], selectedCase },
  })
  const summary = wrapper.get('details')
  expect(summary.text()).toContain('1378 compared / 1391 committed')
  expect(summary.text()).toContain('Skipped 13 boot')
  expect(summary.text()).toContain('Checked pc, gpr')
  expect(summary.text()).toContain('Unchecked memory')
  const failure = {
    name: 'sub.soc',
    ok: false,
    failure: { kind: 'difftest_mismatch' },
    metrics: {
      difftest: {
        enabled: true,
        first_mismatch: {
          seq: 0,
          pc: '0x14',
          field: 'gpr',
          expected: '0x0',
          actual: '0x1',
        },
      },
    },
  }
  await wrapper.setProps({ selectedCase: failure, cases: [failure] })
  expect(wrapper.get('details').attributes('open')).toBeDefined()
  expect(wrapper.text()).toContain('First mismatch #0 at PC 0x14')
  expect(wrapper.text()).toContain('gpr expected 0x0, got 0x1')
  expect(wrapper.text()).toContain('Inspect the instruction')
  expect(wrapper.text()).not.toContain('Skipped 13')
})

it('explains an unverified RTL case even without a stimulus report', () => {
  const wrapper = mount(FrontendSimulationChecks, {
    props: {
      genericRtl: true,
      cases: [{}],
      selectedCase: {
        name: 'silent',
        ok: false,
        failure: { kind: 'pass_pattern_missing' },
      },
    },
  })
  expect(wrapper.text()).toContain('suite pass pattern')
})
