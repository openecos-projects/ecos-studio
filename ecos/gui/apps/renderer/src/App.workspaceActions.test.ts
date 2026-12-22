import { describe, expect, it } from 'vitest'
import source from './App.vue?raw'

describe('App workspace actions', () => {
  it('consumes workspace wizard requests from project management', () => {
    expect(source).toContain('useWorkspaceWizardRequest()')
    expect(source).toContain('consumeWorkspaceWizardRequest()')
    expect(source).toContain('showNewProjectWizard.value = true')
  })

  it('hosts the flow-scoped step configuration editor in a top-level dialog', () => {
    expect(source).toContain('watch(stepConfigDialogRequestCount,')
    expect(source).toContain(':visible="showStepConfigDialog"')
    expect(source).toContain('@update:visible="updateStepConfigDialogVisibility"')
    expect(source).toContain('<WorkspaceStepConfigDialog')
    // No footer: the dialog closes via the header X / ESC through the same guard.
    expect(source).not.toContain('<template #footer>')
  })

  it('passes null workspace-path to AiCopilotDrawer when a frontend workspace is active', () => {
    const start = source.indexOf('<AiCopilotDrawer')
    const end = source.indexOf('/>', start)
    const copilotTag = source.slice(start, end)

    expect(copilotTag).toContain("currentProject?.designTool === 'frontend'")
    expect(copilotTag).toContain('? null')
    expect(copilotTag).toContain('(currentProject?.path ?? null)')
  })
})

describe('workspace update', () => {
  it('opens the creation wizard with the active workspace snapshot for backend updates', () => {
    const start = source.indexOf('async function openWorkspaceReconfigureWizard')
    const end = source.indexOf(
      'async function buildReconfigureWizardInitialConfig',
      start,
    )
    const updateSource = source.slice(start, end)

    expect(updateSource).toContain('getWorkspaceRuntimeSnapshotApi(session.workspaceId)')
    expect(updateSource).toContain('workspaceReconfigureInitialConfig(')
    expect(updateSource).not.toContain('refreshConfigApi')
    expect(updateSource).toContain('buildReconfigureWizardInitialConfig')
    expect(updateSource).toContain(
      'reconfigureWorkspacePath.value = normalizedWorkspacePath',
    )
    expect(updateSource).toContain('showNewProjectWizard.value = true')
  })
})
