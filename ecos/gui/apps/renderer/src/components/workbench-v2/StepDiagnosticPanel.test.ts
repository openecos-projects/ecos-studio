// @vitest-environment happy-dom
import { mount, flushPromises } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardFlowStep } from '@/components/workspace-dashboard/flowDashboardData'
import { diagnoseFailure } from './failureDiagnosis'
import StepDiagnosticPanel from './StepDiagnosticPanel.vue'

const { previewWorkspaceRepair, applyWorkspaceRepair, creationModel } = vi.hoisted(
  () => ({
    previewWorkspaceRepair: vi.fn(),
    applyWorkspaceRepair: vi.fn(),
    creationModel: vi.fn(),
  }),
)

vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({
    diagnostics: { previewWorkspaceRepair, applyWorkspaceRepair },
    workspaceCreationModel: { get: creationModel },
  }),
}))

const repairContext = {
  projectPath: '/projects/gcd2',
  workspacePath: '/projects/gcd2/ws_0006',
  workspaceId: 'ws_0006',
}

function makeStep(overrides: Partial<DashboardFlowStep> = {}): DashboardFlowStep {
  return {
    id: 'timing_optimization',
    path: 'timingOptimization',
    label: 'Sizer',
    status: 'failed',
    runtime: '1 m 9 s',
    peakMemoryMb: 3843,
    checklist: [],
    checkState: 'blocked',
    thumbnail: null,
    macroPlacementSource: null,
    ...overrides,
  }
}

function makeUtilizationDiagnosis() {
  return diagnoseFailure({
    step: 'timing_optimization',
    persistedFailure: {
      kind: 'input_error',
      code: 'placement.area_or_density_infeasible',
      confidence: 'confirmed',
      summary:
        'timing_optimization(sizer) worker reported failure: RuntimeError: utilization 111.82% is larger than the 99.00% limit. Please change the core size.',
      message:
        'timing_optimization(sizer) worker reported failure: RuntimeError: utilization 111.82% is larger than the 99.00% limit.',
      recovery_start_step: 'pre_floorplan',
      facts: {
        utilization_pct: 111.82,
        limit_pct: 99.0,
      },
      actions: [
        {
          id: 'fork_candidate',
          tier: 'guided',
          label_key: 'diagnostic.action.fork_candidate',
          label_fallback: 'Fork candidate',
          ui_target: 'step_config',
          params: {
            from_step: 'pre_floorplan',
            params: { 'floorplan.core_util': 0.6 },
          },
          rerun_from_step: 'pre_floorplan',
          prefer_fork: true,
        },
      ],
    },
  })
}

beforeEach(() => {
  previewWorkspaceRepair.mockReset()
  applyWorkspaceRepair.mockReset()
  creationModel.mockReset()
})

describe('StepDiagnosticPanel', () => {
  it('allows a future native option only with fresh metadata, rejecting explicit vetoes and ambiguous patches', async () => {
    const key = 'route.RT.-enable_timing'
    const support = {
      schemaVersion: 1,
      catalogued: true,
      native: 'supported',
      consumption: 'unknown',
      recommendable: true,
    }
    for (const [parameter, capability, expected] of [
      [key, support, true],
      [key, { ...support, native: 'unsupported' }, false],
      ['timing_opt.hold_margin', { ...support, recommendable: false }, false],
      ['timing_opt.vt_suffixes', undefined, false],
    ] as const) {
      creationModel.mockResolvedValueOnce({
        discovery: { parameterCatalog: [{ id: parameter, support: capability }] },
      })
      const diagnosis = makeUtilizationDiagnosis()!
      const wrapper = mount(StepDiagnosticPanel, {
        props: {
          diagnosis: {
            ...diagnosis,
            overflowPct: undefined,
            actions: [
              { ...diagnosis.actions[0], params: { step: 'routing', [parameter]: 1 } },
            ],
          },
          step: makeStep(),
          repairContext,
        },
      })
      await flushPromises()
      expect(wrapper.find(`input[id="repair-param-${parameter}"]`).exists()).toBe(
        expected,
      )
      wrapper.unmount()
    }
    expect(previewWorkspaceRepair).not.toHaveBeenCalled()
  })
  it('exposes editable recommended config and executes one-click save & rerun from pre_floorplan', async () => {
    previewWorkspaceRepair.mockResolvedValue({
      availability: 'available',
      mode: 'dry_run',
      status: 'planned',
      action: 'fork_candidate',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      target_workspace: 'ws_0006_fix_2',
      fingerprint: 'fp-55',
      changes: [],
      invalidates_steps: ['pre_floorplan', 'timing_optimization'],
      rerun_from_step: 'pre_floorplan',
      warnings: [],
    })
    applyWorkspaceRepair.mockResolvedValue({
      availability: 'available',
      mode: 'apply',
      status: 'applied',
      action: 'fork_candidate',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      target_workspace: '/projects/gcd2/ws_0006_fix_2',
      rerun_from_step: 'pre_floorplan',
      changes: [],
      invalidates_steps: ['pre_floorplan', 'timing_optimization'],
      warnings: [],
      verification: { blocker_resolved: true, remaining_blockers: 0, diagnostics: [] },
    })

    const wrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep(),
        diagnosis: makeUtilizationDiagnosis(),
        repairContext,
        workspaceParams: { 'floorplan.core_util': 0.8 },
        existingWorkspaceIds: ['ws_0006', 'ws_0006_fix'],
        busy: false,
      },
    })
    try {
      expect(wrapper.text()).toContain('Physical capacity')
      expect(wrapper.text()).toContain('111.82%')
      expect(wrapper.text()).toContain('Current: 0.8')
      expect(wrapper.text()).toContain('Recommended: 0.75')
      expect(wrapper.text()).toContain('pre_floorplan')

      const candidateInput = wrapper.get<HTMLInputElement>('#step-repair-candidate-id')
      expect(candidateInput.element.value).toBe('ws_0006_fix_2')

      const paramInput = wrapper.get<HTMLInputElement>(
        'input[id="repair-param-floorplan.core_util"]',
      )
      expect(paramInput.element.value).toBe('0.75')

      // Invalid value blocks save button
      await paramInput.setValue('1.5')
      expect(wrapper.get('button.wb-primary').attributes('disabled')).toBeDefined()

      // Risky high value shows warning but remains valid
      await paramInput.setValue('0.8')
      expect(wrapper.text()).toContain('99%')

      // User adjusts to 0.55 and clicks Save & Rerun
      await paramInput.setValue('0.55')
      expect(wrapper.find('.step-reset-rec').exists()).toBe(true)

      await wrapper.get('button.wb-primary').trigger('click')
      await flushPromises()

      expect(previewWorkspaceRepair).toHaveBeenCalledWith({
        ...repairContext,
        action: 'fork_candidate',
        targetWorkspace: 'ws_0006_fix_2',
        params: {
          from_step: 'pre_floorplan',
          params: { 'floorplan.core_util': 0.55 },
        },
      })
      expect(applyWorkspaceRepair).toHaveBeenCalledWith({
        ...repairContext,
        action: 'fork_candidate',
        targetWorkspace: 'ws_0006_fix_2',
        params: {
          from_step: 'pre_floorplan',
          params: { 'floorplan.core_util': 0.55 },
        },
        expectedFingerprint: 'fp-55',
      })
      expect(wrapper.emitted('repairedAndRun')).toEqual([
        [
          {
            workspaceId: 'ws_0006_fix_2',
            rerunFromStep: 'pre_floorplan',
            actionId: 'fork_candidate',
          },
        ],
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it('supports in-place save & rerun via set_param from pre_floorplan', async () => {
    previewWorkspaceRepair.mockResolvedValue({
      availability: 'available',
      mode: 'dry_run',
      status: 'planned',
      action: 'set_param',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      fingerprint: 'fp-inplace',
      changes: [],
      invalidates_steps: ['pre_floorplan'],
      rerun_from_step: 'pre_floorplan',
      warnings: [],
    })
    applyWorkspaceRepair.mockResolvedValue({
      availability: 'available',
      mode: 'apply',
      status: 'applied',
      action: 'set_param',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      rerun_from_step: 'pre_floorplan',
      changes: [],
      invalidates_steps: ['pre_floorplan'],
      warnings: [],
      verification: { blocker_resolved: true, remaining_blockers: 0, diagnostics: [] },
    })

    const wrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep(),
        diagnosis: makeUtilizationDiagnosis(),
        repairContext,
        workspaceParams: { 'floorplan.core_util': 0.8 },
        busy: false,
      },
    })
    try {
      const inPlaceRadio = wrapper.get<HTMLInputElement>('input[value="in_place"]')
      await inPlaceRadio.setValue(true)
      await wrapper.get('button.wb-primary').trigger('click')
      await flushPromises()

      expect(previewWorkspaceRepair).toHaveBeenCalledWith({
        ...repairContext,
        action: 'set_param',
        params: { key: 'floorplan.core_util', value: 0.75 },
      })
      expect(applyWorkspaceRepair).toHaveBeenCalledWith({
        ...repairContext,
        action: 'set_param',
        params: { key: 'floorplan.core_util', value: 0.75 },
        expectedFingerprint: 'fp-inplace',
      })
      expect(wrapper.emitted('repairedAndRun')).toEqual([
        [
          {
            workspaceId: undefined,
            rerunFromStep: 'pre_floorplan',
            actionId: 'set_param',
          },
        ],
      ])
    } finally {
      wrapper.unmount()
    }
  })

  it('shows upstream root-cause navigation for downstream blocked steps and localized notices', async () => {
    const blockedWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({ id: 'routing', label: 'Route', status: 'queued' }),
        blockedBy: {
          stepId: 'timing_optimization',
          label: 'Sizer',
          diagnosis: makeUtilizationDiagnosis(),
        },
      },
    })
    try {
      expect(blockedWrapper.text()).toContain('Blocked by Upstream Failure')
      expect(blockedWrapper.text()).toContain('111.82%')
      await blockedWrapper.get('button.wb-primary').trigger('click')
      expect(blockedWrapper.emitted('selectStep')).toEqual([['timing_optimization']])
    } finally {
      blockedWrapper.unmount()
    }

    const noticeWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({
          id: 'placement',
          label: 'Place',
          status: 'succeeded',
          notices: [
            {
              code: 'place.target_density_ignored',
              message: 'raw notice',
              level: 'warning',
              param: 'place.target_density',
              values: { target: 0.2, utilization: 0.929 },
            },
          ],
        }),
      },
    })
    try {
      expect(noticeWrapper.text()).toContain('place.target_density (0.2)')
      expect(noticeWrapper.text()).toContain('0.929')
      await noticeWrapper.get('button').trigger('click')
      expect(noticeWrapper.emitted('params')).toEqual([[]])
    } finally {
      noticeWrapper.unmount()
    }
  })

  it('provides inline guided config and actions across routing congestion, OOM, STA timing, stale reports, notices, and readiness', async () => {
    // 1. A routing error alone leaves the outline unchanged.
    const routingDiag = diagnoseFailure({
      step: 'routing',
      persistedFailure: {
        kind: 'input_error',
        code: 'routing.congestion_or_unrouted',
        confidence: 'confirmed',
        summary: '4 unrouted nets',
        message: '4 unrouted nets',
        facts: { unrouted_nets: 4, layer: 'M3', x: 10, y: 20 },
        actions: [
          {
            id: 'routing.congestion_or_unrouted',
            tier: 'guided',
            label_key: 'locate',
            label_fallback: 'Locate',
            ui_target: 'chip_viewer.coords',
          },
        ],
      },
    })
    const routingWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({ id: 'routing', label: 'Route', status: 'failed' }),
        diagnosis: routingDiag,
        repairContext,
        workspaceParams: {
          'floorplan.core_util': 0.65,
          'placement:place.target_density': 0.8,
        },
      },
    })
    try {
      expect(routingWrapper.text()).toContain('Physical capacity')
      expect(
        routingWrapper.find('input[id="repair-param-floorplan.core_util"]').exists(),
      ).toBe(false)
      expect(
        routingWrapper
          .find('input[id="repair-param-placement:place.target_density"]')
          .exists(),
      ).toBe(true)
      expect(routingWrapper.text()).toContain('Locate in Chip Viewer')
      expect(routingWrapper.text()).toContain('placement')
    } finally {
      routingWrapper.unmount()
    }

    // 2. OOM on STA exposes sta.max_parallel_corners with reduced recommended count
    const oomDiag = diagnoseFailure({
      step: 'sta',
      persistedFailure: {
        kind: 'tool_crash',
        code: 'resource.oom_killed',
        confidence: 'confirmed',
        summary: 'OOM killed',
        message: 'OOM killed',
      },
    })
    const oomWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({ id: 'sta', label: 'STA', status: 'failed' }),
        diagnosis: oomDiag,
        repairContext,
        workspaceParams: { 'sta.max_parallel_corners': 6 },
      },
    })
    try {
      const parallelInput = oomWrapper.get<HTMLInputElement>(
        'input[id="repair-param-sta.max_parallel_corners"]',
      )
      expect(parallelInput.element.value).toBe('3')
      expect(oomWrapper.text()).toContain('not directly comparable')
    } finally {
      oomWrapper.unmount()
    }

    // 3. Stale DRC report provides 1-click Force Rerun Step
    const staleDiag = diagnoseFailure({
      step: 'drc',
      persistedFailure: {
        kind: 'input_error',
        code: 'drc.report_stale',
        confidence: 'confirmed',
        summary: 'Stale DRC report',
        message: 'Stale DRC report',
      },
    })
    const staleWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({ id: 'drc', label: 'DRC', status: 'failed' }),
        diagnosis: staleDiag,
      },
    })
    try {
      await staleWrapper.get('button.wb-primary').trigger('click')
      expect(staleWrapper.emitted('forceRerun')).toEqual([[]])
    } finally {
      staleWrapper.unmount()
    }

    // 4. Notice with repairContext exposes inline target_density edit + Save & Rerun
    previewWorkspaceRepair.mockResolvedValueOnce({
      availability: 'available',
      mode: 'dry_run',
      status: 'planned',
      action: 'set_param',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      fingerprint: 'fp-density',
      changes: [],
      invalidates_steps: ['placement'],
      rerun_from_step: 'placement',
      warnings: [],
    })
    applyWorkspaceRepair.mockResolvedValueOnce({
      availability: 'available',
      mode: 'apply',
      status: 'applied',
      action: 'set_param',
      tier: 'guided',
      project: '/projects/gcd2',
      workspace: 'ws_0006',
      rerun_from_step: 'placement',
      changes: [],
      invalidates_steps: ['placement'],
      warnings: [],
      verification: { blocker_resolved: true, remaining_blockers: 0, diagnostics: [] },
    })
    const noticeEditWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({
          id: 'placement',
          label: 'Place',
          status: 'succeeded',
          notices: [
            {
              code: 'place.target_density_ignored',
              message: 'raw notice',
              level: 'warning',
              param: 'place.target_density',
              values: { target: 0.2, utilization: 0.929 },
            },
          ],
        }),
        repairContext,
        workspaceParams: { 'placement:place.target_density': 0.2 },
      },
    })
    try {
      const densityInput = noticeEditWrapper.get<HTMLInputElement>(
        'input[id="notice-param-placement:place.target_density"]',
      )
      expect(densityInput.element.value).toBe('0.95')
      await noticeEditWrapper.get('button.wb-primary').trigger('click')
      await flushPromises()
      expect(applyWorkspaceRepair).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'set_param',
          params: { key: 'placement:place.target_density', value: 0.95 },
          expectedFingerprint: 'fp-density',
        }),
      )
      expect(noticeEditWrapper.emitted('repairedAndRun')).toEqual([
        [{ workspaceId: undefined, rerunFromStep: 'placement', actionId: 'set_param' }],
      ])
    } finally {
      noticeEditWrapper.unmount()
    }

    // 5. Readiness blocker renders localized guidance & repair jump inside the step card
    const readinessWrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep({ id: 'synthesis', label: 'Synthesis', status: 'queued' }),
        readinessDiagnostics: [
          {
            schema_version: 1,
            id: 'r1',
            scope: 'workspace',
            severity: 'warning',
            confidence: 'confirmed',
            kind: 'snapshot',
            code: 'workspace.snapshot_drifted',
            summary: 'Snapshot drifted',
            fingerprint: 'fp-drift',
            cause_step: 'synthesis',
            actions: [
              {
                id: 'refresh_workspace',
                tier: 'guided',
                label_key: 'refresh',
                label_fallback: 'Refresh',
              },
            ],
          },
        ],
      },
    })
    try {
      expect(readinessWrapper.text()).toContain('Readiness Warning')
      await readinessWrapper.get('button.wb-primary').trigger('click')
      expect(readinessWrapper.emitted('jump')?.[0]?.[0]).toMatchObject({
        action: { id: 'refresh_workspace' },
      })
    } finally {
      readinessWrapper.unmount()
    }
  })
})

it.each([
  ['input_error', '103.04'],
  ['tool_error', '103.44'],
])('forks only the utilization after a Sizer %s', async (kind, pct) => {
  const diagnosis = diagnoseFailure({
    step: 'timing_optimization',
    persistedFailure: {
      kind,
      summary: 'Sizer failed',
      code: 'step.failed',
      message: 'Sizer failed',
      evidence: [{ text: `utilization ${pct}% is larger than the 99.00% limit` }],
    },
  })
  expect(diagnosis.category).toBe('physical_capacity')
  expect(diagnosis.summary).toContain(pct)
  const wrapper = mount(StepDiagnosticPanel, {
    props: {
      step: makeStep(),
      diagnosis,
      repairContext,
      workspaceParams: { 'floorplan.core_util': 0.78, 'design.frequency_mhz': 200 },
    },
  })
  expect(wrapper.text()).toContain('+7%')
  expect(wrapper.text()).toContain('fixed frame')
  previewWorkspaceRepair.mockResolvedValue({
    availability: 'available',
    status: 'planned',
    fingerprint: 'fp',
  })
  applyWorkspaceRepair.mockResolvedValue({
    availability: 'available',
    status: 'applied',
    target_workspace: 'ws_0006_fix',
  })
  await wrapper.get('section.tech-card button').trigger('click')
  await flushPromises()
  expect(applyWorkspaceRepair).toHaveBeenCalledWith({
    ...repairContext,
    action: 'fork_candidate',
    expectedFingerprint: 'fp',
    targetWorkspace: 'ws_0006_fix',
    params: { from_step: 'pre_floorplan', params: { 'floorplan.core_util': 0.73 } },
  })
  expect(wrapper.emitted('repairedAndRun')?.[0]).toEqual([
    {
      workspaceId: 'ws_0006_fix',
      rerunFromStep: 'pre_floorplan',
      actionId: 'fork_candidate',
    },
  ])
  wrapper.unmount()
})
it('does not offer a rescue for a limit or an unrelated percentage', () => {
  expect(
    diagnoseFailure({ logs: 'Sizer utilization 99% progress 103.44%' }).overflowPct,
  ).toBeUndefined()
})

it('stops before apply when the rescue preview points at the source workspace', async () => {
  const wrapper = mount(StepDiagnosticPanel, {
    props: {
      step: makeStep(),
      repairContext,
      diagnosis: { ...makeUtilizationDiagnosis(), actions: [] },
      workspaceParams: { 'floorplan.core_util': 0.78 },
    },
  })
  previewWorkspaceRepair.mockResolvedValue({
    availability: 'available',
    status: 'planned',
    fingerprint: 'fp',
    target_workspace: repairContext.workspaceId,
  })
  await wrapper.get('section.tech-card button').trigger('click')
  await flushPromises()
  expect(applyWorkspaceRepair).not.toHaveBeenCalled()
  expect(wrapper.emitted('repairedAndRun')).toBeUndefined()
  expect(wrapper.get('[role="alert"]').text()).toContain('Unexpected fork target')
  wrapper.unmount()
})

it.each([{ fixedFrame: true }, { 'floorplan.die_builder.mode': 'die_size' }])(
  'prevents automatic expansion of fixed frames %o',
  (frame) => {
    const wrapper = mount(StepDiagnosticPanel, {
      props: {
        step: makeStep(),
        diagnosis: makeUtilizationDiagnosis(),
        repairContext,
        workspaceParams: { ...frame, 'floorplan.core_util': 0.78 },
      },
    })
    expect(wrapper.text()).toContain('Fixed frame')
    expect(wrapper.text()).not.toContain('Fork low-utilization')
    expect(wrapper.text()).not.toContain('core_util = 0.6')
    expect(wrapper.find('input[id="repair-param-floorplan.core_util"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  },
)
