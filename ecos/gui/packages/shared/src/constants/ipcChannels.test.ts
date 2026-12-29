import { describe, expect, it } from 'vitest'

import { desktopApiEventChannels, desktopApiIpcChannels } from './ipcChannels.ts'

function valuesOf(record: Record<string, string>): string[] {
  return Object.values(record)
}

describe('desktop IPC channel constants', () => {
  it('keeps IPC channel values unique', () => {
    const values = valuesOf(desktopApiIpcChannels)
    expect(new Set(values).size).toBe(values.length)
  })

  it('keeps event channel values unique', () => {
    const values = valuesOf(desktopApiEventChannels)
    expect(new Set(values).size).toBe(values.length)
  })

  it('uses namespaced channel values', () => {
    const values = [
      ...valuesOf(desktopApiIpcChannels),
      ...valuesOf(desktopApiEventChannels),
    ]

    expect(values).not.toHaveLength(0)
    for (const value of values) {
      if (value.startsWith('areaEstimate:')) {
        expect(value).toMatch(
          /^areaEstimate:(?:run|whatIf|cancel|pickDirectory|pickFiles|applyProjectCoreUtil)$/,
        )
      } else if (value.startsWith('timingEstimate:')) {
        expect(value).toMatch(/^timingEstimate:(?:run|whatIf|cancel)$/)
      } else if (value.startsWith('copilot:')) {
        expect(value).toMatch(
          /^copilot:(?:discoverLocalModels|discoverLocalConfigs|pickLocalConfigFile|importLocalConfig|fetchModels|diagnoseAiProvider|probeCapabilities|setSessionApiKey|clearSessionApiKey|listThreads|createThread|selectThread|deleteThread|confirmProposal|confirmProjectConfigProposal|confirmTuningLaunchProposal|dismissProposal|focusLayoutTarget|getPriorsStatus|getStatus|saveConfig|clearApiKey|sendMessage|abort|getHistory|clearHistory|applyMacroProposal|applyRtlProposal|runFastcheck|event)$/,
        )
      } else {
        expect(value).toMatch(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/)
      }
    }
  })

  it('defines the read-only engineering analysis channel', () => {
    expect(desktopApiIpcChannels.backendWorkspaceReadEngineeringAnalysis).toBe(
      'backend-workspace:read-engineering-analysis',
    )
    expect(desktopApiIpcChannels.backendWorkspaceReadQualityAnalysis).toBe(
      'backend-workspace:read-quality-analysis',
    )
  })

  it('defines the read-only workspace step log channel', () => {
    expect(desktopApiIpcChannels.studioSourcesReadWorkspaceStepLog).toBe(
      'studio-sources:read-workspace-step-log',
    )
  })

  it('defines the built-in design scaffold channel', () => {
    expect(desktopApiIpcChannels.studioSourcesScaffoldTemplate).toBe(
      'studio-sources:scaffold-template',
    )
  })

  it('exposes reset and saved edit history as workspace commands', () => {
    expect(desktopApiIpcChannels.workspaceResetLayoutEdits).toBe(
      'workspace:reset-layout-edits',
    )
    expect(desktopApiIpcChannels.workspaceReadLayoutEditSummary).toBe(
      'workspace:read-layout-edit-summary',
    )
  })

  it('defines readiness and project doctor channels', () => {
    expect(desktopApiIpcChannels).toMatchObject({
      workspacePreviewSlim: 'workspace:preview-slim',
      workspaceSlimIntermediates: 'workspace:slim-intermediates',
      workspaceExportReceipt: 'workspace:export-receipt',
      workspaceExperimentReadiness: 'workspace:experiment-readiness',
      previewWorkspaceRepair: 'workspace:preview-repair',
      applyWorkspaceRepair: 'workspace:apply-repair',
      copyDiagnosticText: 'diagnostics:copy-text',
      exportDiagnosticBundle: 'diagnostics:export-bundle',
      checkWorkspaceReadiness: 'workspace:check-readiness',
      inspectProjectDoctor: 'project:inspect-doctor',
      repairProjectDoctor: 'project:repair-doctor',
    })
  })

  it('defines a chip viewer launch channel', () => {
    expect(desktopApiIpcChannels.chipViewerOpen).toBe('chip-viewer:open')
  })

  it('defines a chip viewer open-status channel', () => {
    expect(desktopApiIpcChannels.chipViewerIsOpen).toBe('chip-viewer:is-open')
  })
})

it('namespaces the complete AI workspace contract', () => {
  expect(
    Object.values(desktopApiIpcChannels).filter((name) =>
      name.startsWith('ai-workspace:'),
    ),
  ).toEqual([
    'ai-workspace:pick-local-rtl',
    'ai-workspace:inspect-local-rtl',
    'ai-workspace:create-project-from-intake',
    'ai-workspace:create-demo-project',
    'ai-workspace:load-project-rtl-context',
    'ai-workspace:preview-draft',
    'ai-workspace:generate-draft',
    'ai-workspace:simulate-draft',
    'ai-workspace:apply-draft',
    'ai-workspace:launch-auto-closure',
    'ai-workspace:auto-closure-status',
    'ai-workspace:select-baseline',
    'ai-workspace:open-candidate',
  ])
})

it('keeps ecosup request and progress channels stable', () => {
  expect(desktopApiIpcChannels.ecosup).toBe('ecosup:request')
  expect(desktopApiEventChannels.ecosupProgress).toBe('ecosup:progress')
})
