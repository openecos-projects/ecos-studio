import { expect, it } from 'vitest'
import { fixture, comparisonFixture } from './analysisFixtures'
import {
  buildClosureBlockers,
  computeAnalysisTabTones,
  buildPhysicalInsights,
  buildPowerInsights,
} from './analysisBlockers'
import {
  area,
  cap,
  current,
  duration,
  memory,
  ns,
  wire,
  resistance,
  time,
  power,
  pct,
} from './analysisFormat'

it('orders blocked DRVs before failing timing, verification and advisory signals', () => {
  const s = fixture()
  s.timing.corners[0].hold.wnsNs = -0.03
  s.verification.lvs.violationCount = 1
  s.verification.lec.status = 'incomplete'
  const rows = buildClosureBlockers(s, null, null, [])
  expect(rows[0]).toMatchObject({
    id: 'drv',
    severity: 'blocked',
    paramStep: 'timingOptimization',
    layoutStep: 'sta',
  })
  expect(rows.filter((r) => r.severity === 'fail').map((r) => r.id)).toEqual([
    'setup',
    'hold',
    'frequency',
    'cts',
    'drc',
    'lvs',
    'antenna',
    'lec',
    'em',
  ])
  expect(rows.slice(10).every((row) => row.severity === 'warn')).toBe(true)
  expect(computeAnalysisTabTones(s, null, [])).toEqual({
    overview: 'bad',
    timing: 'bad',
    verification: 'bad',
    power: 'bad',
    physical: 'warn',
    convergence: 'neutral',
  })
})
it('requires measured thresholds including unused metals and does not mutate layer order', () => {
  const { physical: p, power: m } = fixture()
  p.routingLayers.reverse()
  expect(buildPhysicalInsights(p).map((r) => r.id)).toEqual([
    'overflow',
    'metal',
    'detour',
  ])
  expect(p.routingLayers[0].layerName).toBe('MET4')
  p.routingLayers[0].wireLenUm = 0.001
  p.congestionByStep[1].vhRatio = 1.799
  p.wirelength.detourRatio = 1.349
  expect(buildPhysicalInsights(p)).toEqual([])
  expect(buildPowerInsights(m).map((i) => i.id)).toEqual([
    'clock',
    'synthetic',
    'exploratory',
    'em',
  ])
  m.power.groups[0].percent = 34.99
  m.emir.available = false
  expect(buildPowerInsights(m)).toEqual([])
})
it('distinguishes unrun checks, antenna coverage and checklist severity', () => {
  const { verification: v } = fixture()
  for (const gate of Object.values(v)) gate.available = false
  const s = { workspacePath: '/hhl', verification: v }
  expect(buildClosureBlockers(s, null, null, [])).toEqual([])
  expect(
    Object.values(computeAnalysisTabTones(s, null, [])).every((t) => t === 'neutral'),
  ).toBe(true)
  v.antenna.available = true
  v.antenna.violationCount = 0
  expect(computeAnalysisTabTones(s, null, []).verification).toBe('warn')
  v.antenna.pinsMissingAntennaInfo = v.antenna.skippedSegments = 0
  const finding = {
    id: 'x',
    step: 'post_route_lec',
    category: 'formal',
    title: 'LEC',
    summary: '',
    state: 'attention',
    blocked: false,
  }
  expect(buildClosureBlockers(s, null, null, [finding])).toMatchObject([
    { severity: 'warn', domainTab: 'verification' },
  ])
  expect(computeAnalysisTabTones(s, null, [{ ...finding, blocked: true }]).overview).toBe(
    'bad',
  )
})
it('honors fail status, spec fallback, localized messages and positive counts even if DRV is marked pass', () => {
  const c = comparisonFixture()
  c.scalarStatus = 'FAIL'
  expect(buildClosureBlockers(null, c, null, [])[0].severity).toBe('blocked')
  const { timing } = fixture()
  timing.minimumFrequencyMhz = null
  timing.drv.status = 'pass'
  timing.drv.maxCapacitanceViolations = 0
  timing.drv.maxTransitionViolations = 0
  timing.drv.maxFanoutViolations = 2
  const rows = buildClosureBlockers(
    { workspacePath: 'x', timing },
    null,
    { frequencyMhz: 400, drcCount: 3 },
    [],
    'zh-CN',
  )
  expect(rows[0].title).toBe('电气 DRV')
  expect(rows.map((row) => row.id)).toContain('frequency')
  expect(rows.map((row) => row.id)).toContain('drc')
})
it('scales physical units, preserves small signals and distinguishes unknown from zero', () => {
  expect([
    area(1e6),
    wire(1e6),
    wire(1e3),
    cap(1e3),
    resistance(1e6),
    current(1e-6),
    current(0.002),
    power(1000),
    time(-0.005),
  ]).toEqual(['1 mm²', '1 m', '1 mm', '1 pF', '1 MΩ', '1 µA', '2 mA', '1 mW', '-5 ps'])
  expect([duration(3661), memory(2048), pct(null), pct(0), ns(-1e-7)]).toEqual([
    '1h 1m 1s',
    '2 GB',
    '—',
    '0%',
    '-1.00e-7 ns',
  ])
})
it('flags negative TNS and nonzero NVP even if that corner is missing WNS', () => {
  const { timing } = fixture()
  timing.corners[0].hold = { wnsNs: null, tnsNs: -0.2, nvp: 3 }
  const hold = buildClosureBlockers(
    { workspacePath: 'hhl', timing },
    null,
    null,
    [],
  ).find((row) => row.id === 'hold')
  expect(hold?.detail).toContain('ff_0')
  expect(hold?.detail).toContain('— / -0.2 / 3')
})
