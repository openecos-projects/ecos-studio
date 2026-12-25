// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import FrontendReviewChecks from './FrontendReviewChecks.vue'

const { read } = vi.hoisted(() => ({ read: vi.fn() }))
vi.mock('@/api/workspaceResources', () => ({ resolveWorkspaceStepInfoApi: read }))

const scope = {
  status: 'tool_limited',
  checks: {
    yosys_precheck: { status: 'success', gate: 'failed' },
    clockcross: {
      status: 'completed',
      constraint_status: 'needs_review',
      unwaived_errors: 0,
    },
    rtl_buddy_cdc: { status: 'skipped', reason: 'Missing SDC' },
    mapping: { status: 'not_requested' },
    equivalence: { status: 'tool_error', missing_tool: 'eqy' },
    timing: { status: 'timeout' },
    power: { status: 'estimated', total_w: 0 },
  },
  outcomes: {
    yosys_precheck: 'violations',
    clockcross: 'partial',
    rtl_buddy_cdc: 'skipped',
    mapping: 'not_requested',
    equivalence: 'unavailable',
    timing: 'timeout',
    power: 'passed',
  },
}
const props = {
  report: { clockcross: { notes: ['Inspect clk_b'] } },
  state: 'Success',
  running: false,
}
const available = (info: object) => ({ response: 'available', info, message: [] })
beforeEach(() => read.mockReset())

describe('Review checks', () => {
  it('shows all seven CLI outcomes independently of tool completion and preserves zeroes', async () => {
    read.mockResolvedValue(available({ scope }))
    const w = mount(FrontendReviewChecks, { props })
    await flushPromises()
    expect(read).toHaveBeenCalledWith({ step: 'review', id: 'frontend_review_scope' })
    expect(w.findAll('.outcome').map((row) => row.text())).toEqual([
      'Violations',
      'Partial',
      'Skipped',
      'Not requested',
      'Unavailable',
      'Timeout',
      'Passed',
    ])
    expect(w.text()).toContain('1 of 7 passed')
    expect(w.text()).toContain('Missing SDC')
    expect(w.get('[data-check=equivalence] .guidance').text()).toContain(
      'Configure → Manage tools',
    )
    expect(w.get('[data-check=timing] .guidance').text()).toContain('ran out of time')
    expect(w.text()).toContain('Power (W) 0')
    const report = w.get('[data-check=clockcross] .report')
    expect(w.find('pre').exists()).toBe(false)
    report.element.setAttribute('open', '')
    await report.trigger('toggle')
    expect(report.get('pre').text()).toContain('Inspect clk_b')
  })

  it('focuses an individual tool or one domain without changing the combined verdict', async () => {
    read.mockResolvedValue(available({ scope }))
    const w = mount(FrontendReviewChecks, {
      props: { ...props, section: 'timing' },
      slots: { clockcross: '<span>Filtered findings</span>' },
    })
    await flushPromises()
    expect(w.findAll('[data-check]')).toHaveLength(1)
    expect(w.get('[data-check=timing]').attributes('open')).toBeDefined()
    await w.setProps({ section: 'rdc' })
    expect(w.get('header').text()).toBe('Reset domain crossings')
    expect(w.get('.domain-findings').text()).toBe('Filtered findings')
    expect(w.get('[data-check=clockcross] .outcome').text()).toBe('Partial')
    await w.setProps({ section: 'cdc' })
    expect(w.get('header').text()).toBe('Clock domain crossings')
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('keeps independent worst slacks across corners and reveals the critical paths', async () => {
    const timing = {
      status: 'violated',
      corners: [
        {
          status: 'violated',
          liberty: '/lib/slow.lib',
          period_ns: 3,
          setup: { worst_slack_ns: -0.000002, startpoint: 'in', endpoint: 'ff/D' },
          hold: { worst_slack_ns: 1.4 },
        },
        {
          status: 'met',
          liberty: '/lib/fast.lib',
          period_ns: 3,
          setup: { worst_slack_ns: 2 },
          hold: { worst_slack_ns: 0 },
        },
      ],
    }
    read.mockResolvedValue(
      available({
        scope: {
          checks: { timing: { status: 'violated' } },
          outcomes: { timing: 'violations' },
        },
      }),
    )
    const w = mount(FrontendReviewChecks, { props: { ...props, report: { timing } } })
    await flushPromises()
    const row = w.get('[data-check=timing]')
    expect(row.get('.readings .bad').text()).toBe('-0.000002 ns')
    expect(row.get('.readings').text()).toContain('Hold 0 ns')
    expect(row.findAll('.corner')).toHaveLength(2)
    expect(row.get('.corner').text()).toContain('slow.lib')
    expect(row.get('.corner code').text()).toBe('in → ff/D')
    await w.setProps({ section: 'timing' })
    const corners = w.findAll('table.corner')
    expect(corners).toHaveLength(2)
    expect(corners[0]!.get('caption').text()).toContain('Period 3 ns')
    expect(corners[0]!.get('tbody .bad').text()).toBe('-0.000002 ns')
    expect(corners[0]!.get('tbody tr:last-child td:last-child').text()).toBe('—')
    expect(corners[1]!.get('tbody tr:last-child td').text()).toBe('0 ns')
    await w.setProps({
      report: {
        timing: { ...timing, corners: [...timing.corners, { status: 'incomplete' }] },
      },
    })
    await flushPromises()
    expect(w.find('.readings').exists()).toBe(false)
    expect(w.find('table.corner').exists()).toBe(false)
  })

  it('scales power, separates area types and omits inconsistent breakdowns', async () => {
    const mapping = {
      status: 'complete',
      area: 12,
      cells: 8,
      combinational_area: 9,
      sequential_area: 3,
    }
    const power = {
      status: 'estimated',
      total_w: 0.000022,
      internal_w: 0.00002,
      switching_w: 0.000001997,
      leakage_w: 3e-9,
      activity: { source: 'vcd' },
    }
    read.mockResolvedValue(
      available({
        scope: {
          checks: { mapping, power },
          outcomes: { mapping: 'passed', power: 'passed' },
        },
      }),
    )
    const w = mount(FrontendReviewChecks, {
      props: { ...props, report: { mapping, power } },
    })
    await flushPromises()
    expect(w.get('[data-check=mapping] .readings').text()).toContain('12 Liberty units')
    expect(w.get('[data-check=mapping] .track span').attributes('style')).toContain('75%')
    expect(w.get('[data-check=power] .readings').text()).toContain('22 µW')
    expect(w.get('[data-check=power] .readings').text()).toContain('VCD')
    expect(w.get('[data-check=power] .legend').text()).toContain('3 nW')
    await w.setProps({
      report: { mapping: { ...mapping, area: 13 }, power: { ...power, leakage_w: -1 } },
    })
    await flushPromises()
    expect(w.find('.track').exists()).toBe(false)
  })

  it('keeps crossing counts separate from errors and filters only on verdicts', async () => {
    const report = {
      clockcross: { status: 'completed', stats: { crossings: 12, reset_crossings: 0 } },
    }
    read.mockResolvedValue(available({ scope }))
    const w = mount(FrontendReviewChecks, { props: { ...props, report } })
    await flushPromises()
    const row = w.get('[data-check=clockcross]')
    expect(row.get('.readings').text()).toContain('Unwaived errors 0')
    expect(row.get('.readings').text()).toContain('CDC 12')
    expect(row.get('.readings').text()).toContain('RDC 0')
    const filter = w.get('header button')
    await filter.trigger('click')
    expect(filter.attributes('aria-pressed')).toBe('true')
    // Vue Test Utils considers every closed <details> invisible, including its summary.
    const displayed = () =>
      w
        .findAll<HTMLDetailsElement>('[data-check]')
        .filter((el) => el.element.style.display !== 'none')
        .map((el) => el.attributes('data-check'))
    expect(displayed()).toEqual([
      'yosys_precheck',
      'clockcross',
      'rtl_buddy_cdc',
      'equivalence',
      'timing',
    ])
    await filter.trigger('click')
    expect(displayed()).toHaveLength(7)
  })

  it('shows the timing explanation first and retains the failing library path', async () => {
    const corner = { liberty: '/lib dir/slow.lib', reason: 'setup -0.2 ns' }
    read.mockResolvedValue(
      available({
        scope: {
          checks: {
            timing: { status: 'violated', reason: corner.liberty + ': ' + corner.reason },
          },
          outcomes: { timing: 'violations' },
        },
      }),
    )
    const w = mount(FrontendReviewChecks, {
      props: { ...props, report: { timing: { corners: [corner] } } },
    })
    await flushPromises()
    const timing = w.get('[data-check=timing]')
    expect(timing.get('.reason').text()).toBe(corner.reason)
    expect(timing.get('.full-reason').text()).toContain(corner.liberty)
  })

  it('does not infer missing results, even if a snapshot or outcome says success', async () => {
    read.mockResolvedValue(
      available({
        scope: {
          checks: { power: { status: 'estimated' } },
          outcomes: { timing: 'passed', power: 'unexpected' },
        },
      }),
    )
    const w = mount(FrontendReviewChecks, { props })
    await flushPromises()
    expect(w.findAll('.outcome').every((row) => row.text() === 'Unknown')).toBe(true)
  })

  it('labels stale and failed runs and never presents a current pass count for them', async () => {
    read.mockResolvedValue(
      available({
        stale: true,
        reason: 'Changed input',
        scope: { ...scope, outcomes: { timing: 'failed' } },
      }),
    )
    const w = mount(FrontendReviewChecks, { props: { ...props, state: 'Incomplete' } })
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('Changed input')
    expect(w.get('[data-check=timing] .outcome').text()).toBe('Failed')
    expect(w.find('.count').exists()).toBe(false)
  })

  it('ignores late queries on rerun and reports a CLI failure without losing the snapshot', async () => {
    let finish!: (value: unknown) => void
    read
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = resolve
        }),
      )
      .mockRejectedValueOnce(new Error('CLI unavailable'))
    const w = mount(FrontendReviewChecks, { props })
    await w.setProps({ running: true })
    finish(available({ scope }))
    await flushPromises()
    expect(w.find('[data-check]').exists()).toBe(false)
    await w.setProps({ running: false })
    await flushPromises()
    expect(w.get('[role=alert]').text()).toContain('CLI unavailable')
    expect(w.find('[data-check=clockcross] .report').exists()).toBe(true)
    expect(w.find('.count').exists()).toBe(false)
    await w.setProps({ state: 'Unstart' })
    expect(w.text()).toContain('Run RTL Review')
    expect(read).toHaveBeenCalledTimes(2)
  })
})

it('keeps the original OpenSTA errors next to the matching recovery guidance', async () => {
  const timing = 'Error: timing.v line 4388, syntax error'
  const power = 'OpenSTA did not complete (exit -11)'
  read.mockResolvedValue(
    available({
      scope: {
        checks: {
          timing: { status: 'tool_error', reason: timing },
          power: { status: 'tool_error', reason: power },
        },
        outcomes: { timing: 'failed', power: 'failed' },
      },
    }),
  )
  const w = mount(FrontendReviewChecks, { props })
  await flushPromises()
  expect(w.get('[data-check=timing] .guidance').text()).toContain('generated netlist')
  expect(w.get('[data-check=power] .guidance').text()).toContain('stopped')
  expect(w.text()).toContain(timing)
  expect(w.text()).toContain(power)
})

it('summarizes omitted checks and links to the relevant settings', async () => {
  const checks = {
    ...scope.checks,
    rtl_buddy_cdc: { status: 'skipped', reason: 'rtl-buddy-cdc requires review.sdc' },
    timing: { status: 'not_requested' },
  }
  const outcomes = { ...scope.outcomes, timing: 'not_requested' }
  read.mockResolvedValue(available({ scope: { ...scope, checks, outcomes } }))
  const w = mount(FrontendReviewChecks, { props })
  await flushPromises()
  expect(w.get('header').text()).toContain('1 skipped · 2 not requested')
  expect(w.get('[data-check=rtl_buddy_cdc] .reason').text()).toContain(
    'Missing clock constraints',
  )
  expect(w.get('[data-check=mapping] .reason').text()).toContain('Liberty')
  expect(w.get('[data-check=timing] .reason').text()).toContain('Liberty and SDC')
  for (const key of ['mapping', 'rtl_buddy_cdc', 'equivalence', 'timing'])
    await w.get('[data-check=' + key + '] button').trigger('click')
  expect(w.emitted('configure')).toEqual([
    ['review_liberty'],
    ['review_sdc'],
    ['tools'],
    ['review_timing'],
  ])
})
