import { describe, expect, it } from 'vitest'
import { buildFrontendProjectAnalysis } from './frontendProjectAnalysis'

const inputFingerprint = 'a'.repeat(64)

describe('buildFrontendProjectAnalysis', () => {
  it('counts generic design diagnostics and accepts its module-only top contract', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        designKind: 'generic_rtl',
        workspaceId: 'ws_rtl',
        workspaceName: 'counter',
        workspacePath: '/projects/counter/ws_rtl',
        status: 'failed',
        steps: [
          { stage: 'prepare', status: 'success' },
          { stage: 'review', status: 'success' },
          { stage: 'lint', status: 'failed' },
        ],
        detailTexts: {
          prepare: JSON.stringify({
            summary: {
              contracts: [{ id: 'design_top_contract', status: 'module_only' }],
            },
          }),
          review: JSON.stringify({
            summary: { rtl_review: { errors: 0, warnings: 1, actionable_warnings: 1 } },
            review: {
              issues: [
                { ownership: 'design', severity: 'warning', title: 'Unused input' },
              ],
            },
          }),
          lint: JSON.stringify({
            summary: { lint: { design_errors: 2, design_warnings: 3, warnings: 3 } },
            lint: {
              diagnostics: [
                { ownership: 'design', severity: 'error', code: 'MULTIDRIVEN' },
              ],
            },
          }),
        },
      },
    ])

    expect(analysis.workspaces[0]).toMatchObject({
      errors: 2,
      warnings: 4,
      actionableWarnings: 4,
    })
    expect(analysis.findings.map((finding) => finding.title)).toEqual([
      'Unused input',
      'MULTIDRIVEN',
    ])
    const lint = analysis.workspaces[0]?.steps.find((step) => step.stage === 'lint')
    expect(lint?.metrics.find((metric) => metric.id === 'design_errors')).toMatchObject({
      label: 'Design errors',
      value: 2,
    })
  })

  it('keeps unreadable detail artifacts unknown instead of treating them as zero', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_0001',
        workspaceName: 'cpu',
        workspacePath: '/projects/cpu/ws_0001',
        status: 'success',
        steps: [
          { stage: 'prepare', status: 'success' },
          { stage: 'review', status: 'success' },
          { stage: 'elab', status: 'success' },
          { stage: 'lint', status: 'success' },
          { stage: 'sim', status: 'success' },
        ],
        detailTexts: {
          review: null,
          elab: JSON.stringify({ summary: { elab: { errors: 0, warnings: 0 } } }),
          lint: JSON.stringify({ summary: { lint: { cpu_errors: 0, warnings: 0 } } }),
          sim: JSON.stringify({
            summary: { total_cases: 1, passed_cases: 1, failed_cases: 0 },
            cases: [{ ok: true }],
          }),
        },
        unavailablePaths: ['review_fe/report/frontend_detail.json'],
      },
    ])

    expect(analysis).toMatchObject({
      totalCases: 1,
      passedCases: 1,
      failedCases: 0,
      passRate: 1,
    })
    expect(analysis.workspaces[0]).toMatchObject({
      errors: null,
      warnings: null,
      actionableWarnings: null,
    })
    const review = analysis.workspaces[0]?.steps.find((step) => step.stage === 'review')
    expect(review).toMatchObject({ available: false, unavailable: true })
    expect(review?.metrics.find((metric) => metric.id === 'errors')).toMatchObject({
      display: 'Unknown',
      value: null,
    })
  })

  it('keeps malformed detail aggregates unknown instead of treating them as zero', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_malformed',
        workspaceName: 'Malformed report',
        workspacePath: '/projects/cpu/ws_malformed',
        status: 'success',
        steps: [
          { stage: 'review', status: 'success' },
          { stage: 'sim', status: 'success' },
        ],
        detailTexts: {
          review: '{not-json',
          sim: '{not-json',
        },
      },
    ])

    expect(analysis.workspaces[0]).toMatchObject({
      errors: null,
      warnings: null,
      actionableWarnings: null,
      totalCases: null,
      passedCases: null,
      failedCases: null,
      difftestPassed: null,
    })
  })

  it('does not let an unstarted simulation workspace erase completed totals', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_complete',
        workspaceName: 'Complete',
        workspacePath: '/projects/cpu/ws_complete',
        status: 'success',
        steps: [{ stage: 'sim', status: 'success' }],
        detailTexts: {
          sim: JSON.stringify({
            summary: { total_cases: 2, passed_cases: 1, failed_cases: 1 },
          }),
        },
      },
      {
        workspaceId: 'ws_pending',
        workspaceName: 'Pending',
        workspacePath: '/projects/cpu/ws_pending',
        status: 'running',
        steps: [{ stage: 'sim', status: 'running' }],
        detailTexts: { sim: null },
      },
    ])

    expect(analysis).toMatchObject({
      totalCases: 2,
      passedCases: 1,
      failedCases: 1,
      passRate: 0.5,
    })
  })

  it('builds frontend health, comparison, and actionable findings from ECC-FE details', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_0001',
        workspaceName: 'cpu',
        workspacePath: '/projects/cpu/ws_0001',
        status: 'success',
        steps: [
          { stage: 'prepare', status: 'success' },
          { stage: 'review', status: 'success' },
          { stage: 'elab', status: 'success' },
          { stage: 'lint', status: 'success' },
          { stage: 'sim', status: 'success' },
        ],
        detailTexts: {
          prepare: JSON.stringify({
            runtime: '00:00:01',
            summary: {
              inputs: { total_rtl_files: 8, defines: 2, incdirs: 1 },
              contracts: [],
            },
          }),
          review: JSON.stringify({
            summary: {
              rtl_review: {
                errors: 0,
                warnings: 1,
                actionable_warnings: 1,
                modules: 8,
                source_files: 8,
              },
            },
            review: {
              issues: [
                {
                  severity: 'warning',
                  title: 'Wide fanin',
                  detail: 'Review the decode cone.',
                  source: '/rtl/cpu.sv',
                  line: 10,
                },
              ],
            },
          }),
          elab: JSON.stringify({
            summary: {
              elab: { errors: 0, warnings: 0, modules: 116, unresolved_modules: 0 },
            },
            elab: { diagnostics: [] },
          }),
          lint: JSON.stringify({
            summary: {
              lint: { cpu_errors: 0, cpu_warnings: 1, warnings: 25, rules: 3 },
            },
            lint: {
              diagnostics: [
                {
                  severity: 'warning',
                  code: 'UNUSEDSIGNAL',
                  message: 'CPU signal is unused.',
                  ownership: 'cpu',
                  actionable: true,
                },
                {
                  severity: 'warning',
                  code: 'PINCONNECTEMPTY',
                  message: 'Harness pin is empty.',
                  ownership: 'soc',
                  actionable: false,
                },
              ],
            },
          }),
          sim: JSON.stringify({
            summary: { total_cases: 2, passed_cases: 2, failed_cases: 0 },
            cases: [
              { ok: true, metrics: { cycles: 100, difftest: { status: 'passed' } } },
              { ok: true, metrics: { cycles: 120, difftest: { status: 'passed' } } },
            ],
          }),
        },
      },
    ])

    expect(analysis).toMatchObject({
      workspaceCount: 1,
      completeWorkspaceCount: 1,
      completedSteps: 5,
      totalSteps: 5,
      progressPercent: 100,
      totalCases: 2,
      passedCases: 2,
      failedCases: 0,
      passRate: 1,
    })
    expect(analysis.workspaces[0]).toMatchObject({
      errors: 0,
      warnings: 26,
      actionableWarnings: 2,
      cycles: 220,
      difftestPassed: 2,
    })
    expect(analysis.findings.map((finding) => finding.title)).toEqual([
      'Wide fanin',
      'UNUSEDSIGNAL',
    ])
    expect(analysis.workspaces[0]?.steps.map((step) => step.label)).toEqual([
      'Prepare',
      'RTL Review',
      'Elaboration',
      'Lint',
      'Simulation',
    ])
  })

  it('uses the emitted Prepare contract schema and excludes non-CPU review issues', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_0001',
        workspaceName: 'cpu',
        workspacePath: '/projects/cpu/ws_0001',
        status: 'success',
        steps: [
          { stage: 'prepare', status: 'success' },
          { stage: 'review', status: 'success' },
        ],
        detailTexts: {
          prepare: JSON.stringify({
            summary: {
              contracts: [
                { label: 'CPU Filelist', status: 'OK', detail: '8 RTL files' },
                {
                  label: 'Test Suite',
                  status: 'Warning',
                  detail: 'Default smoke suite',
                },
                { label: 'SoC Harness', status: 'Missing', detail: 'No harness found' },
              ],
            },
          }),
          review: JSON.stringify({
            review: {
              issues: [
                {
                  title: 'CPU reset risk',
                  detail: 'Inspect the reset path.',
                  severity: 'warning',
                  ownership: 'cpu',
                },
                {
                  title: 'Yosys frontend limitation',
                  detail: 'The tool could not parse this construct.',
                  severity: 'warning',
                  ownership: 'tool',
                },
              ],
            },
          }),
        },
      },
    ])

    expect(analysis.findings).toEqual([
      expect.objectContaining({
        severity: 'warning',
        title: 'Test Suite needs attention',
        detail: 'Default smoke suite',
      }),
      expect.objectContaining({
        severity: 'error',
        title: 'SoC Harness contract failed',
        detail: 'No harness found',
      }),
      expect.objectContaining({ title: 'CPU reset risk' }),
    ])
  })

  it('counts only configured and reused stages in partial flow progress', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_0002',
        workspaceName: 'cpu branch',
        workspacePath: '/projects/cpu/ws_0002',
        status: 'success',
        startStage: 'review',
        endStage: 'lint',
        steps: [
          { stage: 'prepare', status: 'reused' },
          { stage: 'review', status: 'success' },
          { stage: 'elab', status: 'success' },
          { stage: 'lint', status: 'success' },
          { stage: 'sim', status: 'skipped' },
        ],
      },
    ])

    expect(analysis).toMatchObject({
      completeWorkspaceCount: 1,
      completedSteps: 4,
      totalSteps: 4,
      progressPercent: 100,
    })
    expect(analysis.workspaces[0]?.steps.map((step) => step.stage)).toEqual([
      'prepare',
      'review',
      'elab',
      'lint',
    ])
  })

  it('parses standard frontend QoR artifacts without borrowing the backend layout', () => {
    const generation = 'lint-qor-generation'
    const metrics = JSON.stringify({
      schema_version: 3,
      generation,
      metrics: [
        {
          id: 'cpu_lint_error_count',
          display_name: 'CPU Lint Errors',
          value: 1,
          unit: 'count',
          category: 'lint',
          direction: 'lower_is_better',
          rating: { gate: true, score: false, trend: false },
        },
      ],
    })
    const summary = JSON.stringify({
      schema_version: 4,
      generation,
      analysis_status: 'valid',
      quality_status: 'blocked',
      context: {
        comparison: {
          fingerprint: 'same-workload',
          inputs: { input_fingerprint: inputFingerprint },
        },
      },
      gates: [
        {
          id: 'no_cpu_lint_errors',
          title: 'No CPU-owned lint errors',
          state: 'failed',
          metrics: [
            {
              actual: 1,
              operator: '==',
              expected: 0,
            },
          ],
        },
      ],
    })
    const hotspots = JSON.stringify({
      schema_version: 3,
      generation,
      hotspots: [
        {
          metric_id: 'cpu_lint_diagnostic',
          display_name: 'UNUSEDSIGNAL',
          severity: 'warning',
          description: 'CPU signal is unused.',
          source: { path: 'report/lint_summary.json' },
        },
      ],
    })

    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_qor',
        workspaceName: 'QoR run',
        workspacePath: '/projects/cpu/ws_qor',
        status: 'success',
        steps: [{ stage: 'lint', status: 'success' }],
        detailTexts: { lint: '{}' },
        qorMetricTexts: { lint: metrics },
        qorSummaryTexts: { lint: summary },
        qorHotspotTexts: { lint: hotspots },
      },
    ])

    expect(analysis).toMatchObject({
      qorPassWorkspaceCount: 0,
      qorBlockedWorkspaceCount: 1,
      qorIncompleteWorkspaceCount: 0,
    })
    expect(analysis.workspaces[0]).toMatchObject({
      qorStatus: 'blocked',
      qorAnalyzedSteps: 1,
      qorPassedSteps: 0,
      blockingGates: 1,
    })
    expect(analysis.workspaces[0]?.steps[0]?.qor).toMatchObject({
      status: 'blocked',
      comparisonFingerprint: 'same-workload',
      inputFingerprint,
      available: true,
      metrics: [expect.objectContaining({ id: 'cpu_lint_error_count', display: '1' })],
      gates: [expect.objectContaining({ id: 'no_cpu_lint_errors', state: 'failed' })],
      hotspots: [expect.objectContaining({ label: 'UNUSEDSIGNAL' })],
    })
  })

  it.each(['unstart', 'running', 'skipped'] as const)(
    'ignores stale blocked QoR when the live step is %s',
    (status) => {
      const generation = 'stale-lint-qor'
      const analysis = buildFrontendProjectAnalysis([
        {
          workspaceId: 'ws_stale',
          workspaceName: 'Stale run',
          workspacePath: '/projects/cpu/ws_stale',
          status: status === 'running' ? 'running' : 'not_started',
          steps: [{ stage: 'lint', status }],
          qorMetricTexts: {
            lint: JSON.stringify({ schema_version: 3, generation, metrics: [] }),
          },
          qorSummaryTexts: {
            lint: JSON.stringify({
              schema_version: 4,
              generation,
              analysis_status: 'valid',
              quality_status: 'blocked',
              gates: [
                {
                  id: 'no_cpu_lint_errors',
                  title: 'No CPU-owned lint errors',
                  state: 'failed',
                  metrics: [{ actual: 1, operator: '==', expected: 0 }],
                },
              ],
            }),
          },
          qorHotspotTexts: {
            lint: JSON.stringify({
              schema_version: 3,
              generation,
              hotspots: [
                {
                  metric_id: 'cpu_lint_diagnostic',
                  display_name: 'Old lint failure',
                  severity: 'critical',
                },
              ],
            }),
          },
        },
      ])

      expect(analysis).toMatchObject({
        qorBlockedWorkspaceCount: 0,
        qorIncompleteWorkspaceCount: 1,
      })
      expect(analysis.workspaces[0]).toMatchObject({
        qorStatus: 'incomplete',
        qorAnalyzedSteps: 0,
        blockingGates: 0,
      })
      expect(analysis.workspaces[0]?.steps[0]?.qor).toEqual({
        status: 'incomplete',
        analysisStatus: 'incomplete',
        available: false,
        comparisonFingerprint: '',
        inputFingerprint: '',
        score: null,
        metrics: [],
        gates: [],
        hotspots: [],
        coverageScore: null,
        lineCoveragePct: null,
        branchCoveragePct: null,
        simCases: [],
        findings: [],
        clockPort: null,
        clockPortSource: null,
        noClock: false,
      })
    },
  )

  it('does not report QoR pass for partial artifacts or an unfinished flow', () => {
    const analysis = buildFrontendProjectAnalysis([
      {
        workspaceId: 'ws_partial',
        workspaceName: 'Partial run',
        workspacePath: '/projects/cpu/ws_partial',
        status: 'running',
        steps: [
          { stage: 'prepare', status: 'success' },
          { stage: 'review', status: 'running' },
        ],
        qorMetricTexts: {
          prepare: JSON.stringify({ schema_version: 3, metrics: [] }),
        },
        qorSummaryTexts: {
          prepare: JSON.stringify({
            schema_version: 4,
            quality_status: 'pass',
            gates: [],
          }),
        },
      },
    ])

    expect(analysis.workspaces[0]?.qorStatus).toBe('incomplete')
    expect(analysis.workspaces[0]?.steps[0]?.qor).toMatchObject({
      status: 'incomplete',
      available: false,
    })
  })
})
