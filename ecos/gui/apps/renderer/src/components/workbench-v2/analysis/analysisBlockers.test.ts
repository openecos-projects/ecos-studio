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
  ratioOrPct,
  pct,
} from './analysisFormat'

const drvFinding = {
  id: 'quality.sta.drv_clean',
  step: 'sta',
  category: 'quality_gate',
  title: 'DRV',
  summary: '',
  state: 'failed',
  blocked: false,
}

it('keeps non-blocking electrical failures advisory even with measured violations', () => {
  for (const snapshot of [fixture(), null]) {
    const rows = buildClosureBlockers(snapshot, null, null, [drvFinding])
    const drv = rows.filter((r) => r.id === 'drv' || r.id === 'finding-' + drvFinding.id)
    expect(drv).toMatchObject([{ severity: 'warn' }])
  }
})

it('orders blocked DRVs before failing timing, verification and advisory signals', () => {
  const s = fixture()
  s.timing.corners[0].hold.wnsNs = -0.03
  s.verification.lvs.violationCount = 1
  s.verification.lec.status = 'incomplete'
  const rows = buildClosureBlockers(s, null, null, [{ ...drvFinding, blocked: true }])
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
    'drc',
    'lvs',
    'antenna',
    'lec',
    'em',
  ])
  expect(rows.slice(9).every((row) => row.severity === 'warn')).toBe(true)
  expect(computeAnalysisTabTones(s, null, [])).toEqual({
    overview: 'bad',
    timing: 'bad',
    verification: 'bad',
    power: 'bad',
    physical: 'warn',
    convergence: 'neutral',
    quality: 'neutral',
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
  expect(rows.find((row) => row.id === 'drv')).toMatchObject({
    title: '电气 DRV',
    severity: 'warn',
  })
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
it('surfaces V5 TIMING_FAIL closure gap, GATE_LEC, and pre-route early warnings distinctly', () => {
  const c = comparisonFixture()
  c.scalarStatus = 'FAIL'
  c.qorSnapshotExtension = {
    schemaVersion: 1,
    scoringEngine: 'qor-v4',
    status: 'available',
    score: 0,
    scalarStatus: 'FAIL',
    profile: 'timing_critical',
    qphys: {},
    feasibility: {
      status: 'PHYSICAL_FAIL',
      verdict: 'TIMING_FAIL',
      failureDomain: 'timing_only',
      closureGap: 'Setup WNS -0.28 ns',
      gates: [],
    },
    evidence: { index: 95, state: 'HIGH', integrity: 1, coverage: 1, consistency: 1 },
    diagnoses: [],
    inflation: {
      iPlace: null,
      iRoute: null,
      iTotal: null,
      congestionSeverity: 0.4,
      compatibilityStatus: 'EXACT_COMPATIBLE',
    },
    power: { totalUw: null, budgetUw: null, sourceKind: null, corner: null },
    preRouteEarlyWarning: {
      triggered: true,
      severity: 'WATCH',
      reasons: ['std_ut 0.69 approaching guard'],
      stdUtGuard: 0.7,
      congestionLimit: 0.8,
      setupWnsPeriodRatioGuard: 0.15,
      recommendedAction: 'Inspect placement density',
      rerunFromStep: 'placement',
    },
    artifactIds: [],
  }
  const rows = buildClosureBlockers(null, c, null, [])
  expect(rows).toContainEqual(
    expect.objectContaining({
      id: 'gate',
      severity: 'blocked',
      domainTab: 'timing',
      title: 'Timing fail',
      detail: 'Setup WNS -0.28 ns',
    }),
  )
  expect(rows).toContainEqual(
    expect.objectContaining({
      id: 'early-warning',
      severity: 'warn',
      domainTab: 'physical',
      detail: 'std_ut 0.69 approaching guard',
    }),
  )

  const warning = c.qorSnapshotExtension.preRouteEarlyWarning
  expect(rows.find((row) => row.id === 'early-warning')?.paramStep).toBeUndefined()
  if (!warning) throw new Error('missing early warning fixture')
  warning.severity = 'PRUNE'
  const pruneRows = buildClosureBlockers(null, c, null, [])
  expect(pruneRows.find((row) => row.id === 'early-warning')?.severity).toBe('warn')
  expect(pruneRows.find((row) => row.id === 'gate')?.severity).toBe('blocked')

  for (const blocksTapeout of [false, true]) {
    c.qorSnapshotExtension.feasibility.gates = [
      {
        id: 'GATE_MAX_TRANSITION',
        stage: 'STA',
        state: 'failed',
        blocksTapeout,
        metrics: ['sta_max_transition_violation_count'],
        availability: 'available',
      },
    ]
    const merged = buildClosureBlockers(fixture(), c, null, [drvFinding])
    expect(merged.some((row) => row.id === 'gate-GATE_MAX_TRANSITION')).toBe(false)
    expect(merged.find((row) => row.id === 'drv')?.severity).toBe(
      blocksTapeout ? 'blocked' : 'warn',
    )
  }
  c.qorSnapshotExtension.feasibility.gates = [
    {
      id: 'GATE_LEC',
      stage: 'LEC',
      state: 'failed',
      blocksTapeout: true,
      metrics: ['lec_status'],
      availability: null,
    },
  ]
  const lecRows = buildClosureBlockers(null, c, null, [])
  expect(lecRows).toContainEqual(
    expect.objectContaining({
      id: 'gate-GATE_LEC',
      severity: 'blocked',
      domainTab: 'verification',
      title: 'Signoff Gate · Logical equivalence check',
    }),
  )
  c.qorSnapshotExtension.feasibility.closureGap = 'Unmerged masters: RAM_A (2 instances)'
  c.qorSnapshotExtension.feasibility.gates[0].id = 'GATE_GDS_COMPLETENESS'
  c.qorSnapshotExtension.feasibility.gates[0].metrics = []
  expect(
    buildClosureBlockers(null, c, null, []).find((row) => row.id === 'macro-gds'),
  ).toMatchObject({
    severity: 'blocked',
    detail: expect.stringContaining('RAM_A (2 instances)'),
  })
})

it('only downgrades Fmax with measured clean setup in every corner', () => {
  const { timing } = fixture()
  const rows = () =>
    buildClosureBlockers({ workspacePath: '/test', timing }, null, null, [])
  const severity = () => rows().find((r) => r.id === 'frequency')?.severity
  expect(rows().find((r) => r.id === 'cts')).toMatchObject({
    severity: 'warn',
    detail: expect.stringContaining('0.053 ns'),
  })
  timing.corners[1].setup.wnsNs = 6.968
  expect(severity()).toBe('fail')
  timing.corners[1].setup.nvp = 0
  timing.corners[1].setup.tnsNs = 0
  expect(severity()).toBe('warn')
  timing.corners[0].setup.wnsNs = null
  expect(severity()).toBe('fail')
  timing.corners = []
  expect(severity()).toBe('fail')
})

it('normalizes only complete legacy delay fractions', () => {
  expect(ratioOrPct(0.9983, 0.0017)).toBe('99.83% / 0.17%')
  expect(ratioOrPct(99.83, 0.17)).toBe('99.83% / 0.17%')
  expect(ratioOrPct(0.85, 0.15)).toBe('85% / 15%')
  expect(ratioOrPct(null, 0.25)).toBe('— / 0.25%')
})
