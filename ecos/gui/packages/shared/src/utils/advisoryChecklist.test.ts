import { describe, expect, it } from 'vitest'
import type {
  EccSignoffReviewDetail,
  EccWorkspaceInspectSignoffResult,
} from '../contracts/eccRuntime.ts'
import {
  advisoryStepHasAnomaly,
  isAdvisoryChecklistStep,
  isAdvisoryFlowCompletedFinding,
  reconcileAdvisoryChecklistFindings,
  reconcileAdvisorySignoffAssessment,
  reconcileAdvisoryStepChecklistStatus,
} from './advisoryChecklist.ts'

function completion(step: string) {
  return {
    id: `flow.${step}.completed`,
    step,
    category: 'flow',
    state: 'warning',
    blocked: false,
  }
}

const antenna = completion('antenna_check')
const emir = completion('emir')
const successfulSteps = new Set([
  ' Antenna-Check ',
  'EMIR',
  'drc',
  'lvs',
  'sta',
  'postRouteLec',
])

const antennaFindings = [
  {
    ...antenna,
    id: 'quality.antenna.clean',
    category: 'quality_gate',
    state: 'pass',
    metrics: { antenna_violation_count: 0 },
  },
  { ...antenna, id: 'artifact.antenna_check.report', category: 'report', state: 'pass' },
  { ...antenna, id: 'quality.antenna.coverage', category: 'report', state: 'pass' },
]

function detail(label: string, selector?: string): EccSignoffReviewDetail {
  return {
    kind: 'flow',
    label,
    state: 'warning',
    policy: 'warn',
    owner: 'checklist',
    location: 'home/flow.json',
    reason: 'Review its report and coverage.',
    evidence: selector ? [{ kind: 'flow', path: 'home/flow.json', selector }] : [],
  }
}

function assessment(
  ...details: EccSignoffReviewDetail[]
): EccWorkspaceInspectSignoffResult {
  return {
    status: 'attention',
    groups: [
      {
        id: 'reports',
        label: 'Reports',
        status: 'attention',
        available: 26,
        expected: 26 + details.length,
        summary: 'Reports need attention',
      },
    ],
    risks: [
      {
        severity: 'warning',
        title: 'Reports signoff attention',
        summary: 'Reports need attention',
        details,
      },
    ],
  }
}

describe('ECC advisory checklist reconciliation', () => {
  it.each(['antenna_check', 'antennaCheck', ' ANTENNA - CHECK ', 'EMIR'])(
    'recognizes %s',
    (step) => {
      expect(isAdvisoryChecklistStep(step)).toBe(true)
    },
  )

  it.each(['drc', 'lvs', 'sta', 'postRouteLec', 'antenna', 'antenna_check_extra', ''])(
    'does not classify %s as advisory',
    (step) => {
      expect(isAdvisoryChecklistStep(step)).toBe(false)
    },
  )

  it('requires an exact nonblocking advisory flow completion warning', () => {
    expect(
      isAdvisoryFlowCompletedFinding({
        ...antenna,
        id: ' FLOW.ANTENNACHECK.COMPLETED ',
        category: ' Flow ',
        state: ' Warning ',
      }),
    ).toBe(true)
    for (const finding of [
      {},
      { ...antenna, step: 'drc' },
      { ...antenna, category: 'report' },
      { ...antenna, id: 'flow.antenna_check.completed.extra' },
      { ...antenna, id: 'flow.drc.completed' },
      { ...antenna, blocked: true },
      { ...antenna, state: 'failed' },
    ]) {
      expect(isAdvisoryFlowCompletedFinding(finding)).toBe(false)
    }
  })

  it('marks clean completion as passed across aliases and preserves other findings', () => {
    const mandatory = ['drc', 'lvs', 'sta', 'postRouteLec'].map(completion)
    const result = reconcileAdvisoryChecklistFindings(
      [antenna, emir, ...antennaFindings, ...mandatory],
      successfulSteps,
    )
    expect(result).toEqual([
      { ...antenna, state: 'pass' },
      { ...emir, state: 'pass' },
      ...antennaFindings,
      ...mandatory,
    ])
    expect(antenna.state).toBe('warning')
    expect(reconcileAdvisoryChecklistFindings(result, successfulSteps)).toEqual(result)
    expect(
      reconcileAdvisoryStepChecklistStatus(
        'antennaCheck',
        'succeeded',
        'attention',
        result,
      ),
    ).toBe('passed')
    expect(
      reconcileAdvisoryStepChecklistStatus('emir', 'succeeded', 'attention', result),
    ).toBe('passed')
    expect(
      reconcileAdvisoryStepChecklistStatus('drc', 'succeeded', 'attention', result),
    ).toBe('attention')
    expect(
      reconcileAdvisoryStepChecklistStatus('emir', 'succeeded', 'blocked', result),
    ).toBe('blocked')
    expect(
      reconcileAdvisoryStepChecklistStatus('emir', 'succeeded', undefined, result),
    ).toBeUndefined()
  })

  it.each([
    { ...antennaFindings[0]!, step: 'antennaCheck', state: 'failed' },
    { ...antennaFindings[0]!, state: ' warning ' },
    { ...antennaFindings[1]!, state: 'unavailable' },
    { ...antenna, blocked: true },
    { ...antenna, state: 'pass', blocked: true },
    { ...antenna, id: 'flow.antenna_check.issue', state: '' },
    { ...emir, id: 'quality.emir.result', category: 'quality_gate', state: 'warning' },
    { ...emir, id: 'artifact.emir.report', category: 'report', state: 'failed' },
  ])(
    'keeps the completion warning alongside $id ($state, blocked=$blocked)',
    (finding) => {
      const boilerplate = finding.step === 'emir' ? emir : antenna
      const result = reconcileAdvisoryChecklistFindings(
        [boilerplate, finding],
        successfulSteps,
      )
      expect(result).toEqual([boilerplate, finding])
      expect(
        reconcileAdvisoryStepChecklistStatus(
          boilerplate.step,
          'succeeded',
          'attention',
          result,
        ),
      ).toBe('attention')
    },
  )

  it.each(['failed', 'cancelled', 'running', 'unknown'])(
    'keeps attention when execution is %s',
    (state) => {
      expect(advisoryStepHasAnomaly('emir', false, [])).toBe(true)
      expect(advisoryStepHasAnomaly('emir', true, [{ step: 'emir' }])).toBe(true)
      expect(reconcileAdvisoryChecklistFindings([emir], new Set())).toEqual([emir])
      expect(
        reconcileAdvisoryStepChecklistStatus('emir', state, 'attention', [emir]),
      ).toBe('attention')
    },
  )

  it('removes clean signoff details by label and selector and makes Reports ready', () => {
    const signoff = assessment(
      detail('ANTENNACHECK Flow Completed'),
      detail('EMIR', '/steps/emir'),
    )
    const result = reconcileAdvisorySignoffAssessment(
      signoff,
      [antenna, emir, ...antennaFindings],
      successfulSteps,
    )
    expect(result).toEqual({
      status: 'ready',
      groups: [
        {
          id: 'reports',
          label: 'Reports',
          status: 'ready',
          available: 28,
          expected: 28,
          summary: '28 of 28 requirements ready',
        },
      ],
      risks: [],
    })
    expect(signoff.status).toBe('attention')
    expect(signoff.risks[0]?.details).toHaveLength(2)
    expect(
      reconcileAdvisorySignoffAssessment(result, [antenna, emir], successfulSteps),
    ).toBe(result)
  })

  it('preserves anomalous advisory details and updates mixed risk counts', () => {
    const emirCompletion = detail('emir flow completed')
    const emirReport = {
      ...detail('EMIR report missing', '/steps/emir'),
      kind: 'report' as const,
      state: 'unavailable' as const,
    }
    const signoff = assessment(
      detail('antenna_check flow completed'),
      emirCompletion,
      emirReport,
    )
    const result = reconcileAdvisorySignoffAssessment(
      signoff,
      [
        antenna,
        emir,
        { ...emir, id: 'artifact.emir.report', category: 'report', state: 'unavailable' },
      ],
      successfulSteps,
    )
    expect(result).toMatchObject({
      status: 'attention',
      groups: [
        {
          available: 27,
          expected: 29,
          status: 'attention',
          summary: '2 attention-only checklist requirements',
        },
      ],
      risks: [
        {
          details: [emirCompletion, emirReport],
          summary: '2 attention-only checklist requirements',
        },
      ],
    })
    expect(reconcileAdvisorySignoffAssessment(signoff, [antenna, emir], new Set())).toBe(
      signoff,
    )
  })

  it('preserves mandatory risks and keeps their blocking status', () => {
    const staRisk = {
      severity: 'blocked' as const,
      title: 'STA signoff requirements block export',
      summary: 'Timing failed',
      details: [detail('sta flow completed', '/steps/sta')],
    }
    const signoff = assessment(
      detail('antenna_check flow completed'),
      detail('drc flow completed'),
    )
    signoff.risks.push(staRisk)
    const result = reconcileAdvisorySignoffAssessment(signoff, [antenna], successfulSteps)
    expect(result.status).toBe('blocked')
    expect(result.risks).toEqual([
      {
        ...signoff.risks[0],
        details: [detail('drc flow completed')],
        summary: '1 attention-only checklist requirement',
      },
      staRisk,
    ])
  })
})
