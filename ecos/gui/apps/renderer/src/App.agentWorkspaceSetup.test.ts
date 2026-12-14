import { describe, expect, it } from 'vitest'
import source from './App.vue?raw'
import quickStartSource from './composables/quickStartProgrammatic.ts?raw'

describe('agent workspace creation', () => {
  it('consumes workspace wizard requests from project management', () => {
    expect(source).toContain('useWorkspaceWizardRequest()')
    expect(source).toContain('consumeWorkspaceWizardRequest()')
    expect(source).toContain('showNewProjectWizard.value = true')
  })

  it('persists the frozen contract and returns its workspace for execution tracking', () => {
    expect(source).toContain('workspace_setup_contract.v2.json')
    expect(source).toContain('api.workspace.writeProjectTextFile')
    expect(source).toContain('return { created: true, workspacePath }')
    expect(source).toContain('ownerSessionId,')
    expect(source).not.toContain('void runAllFlow()')
    expect(source).not.toContain('agentShell.expandWorkspaceChat()')
    expect(source).toContain('newProject(config)')
  })

  it('returns the workspace creation failure reason to the chat host', () => {
    expect(source).toContain('lastWorkspaceCreationError.value')
    expect(source).toContain('created: false')
  })

  it('awaits PDK preparation before preserving the Agent session and creating the workspace', () => {
    const start = source.indexOf('async function createWorkspaceFromAgent')
    const end = source.indexOf('provide(agentWorkspaceSetupKey', start)
    const createSource = source.slice(start, end)
    const preparation = createSource.indexOf('await prepareAgentWorkspaceConfig(config)')

    expect(preparation).toBeGreaterThan(-1)
    expect(preparation).toBeLessThan(
      createSource.indexOf('beginPreserveForAgentWorkspaceSwitch'),
    )
    expect(preparation).toBeLessThan(createSource.indexOf('newProject(config)'))
  })

  it('fails closed when SoC-MPC was selected without a validated snapshot', () => {
    expect(source).toContain('contract.mpc_enabled && !config.mpc')
    expect(source).toContain('no validated MPC template was resolved')
  })

  it('keeps the managed project context when opening the new workspace home', () => {
    expect(source).toContain("path: '/workspace/home'")
    expect(source).toContain('projectRoot: contract.project_context.project_root')
    expect(source).toContain('projectName: contract.project_context.project_name')
  })

  it('keeps creation ownership on the original session while retaining the old workspace tab', () => {
    const start = source.indexOf('async function createWorkspaceFromAgent')
    const end = source.indexOf('provide(agentWorkspaceSetupKey', start)
    const createSource = source.slice(start, end)

    expect(createSource).toContain(
      'agentShell.bindTabToWorkspace(ownerSessionId, workspacePath)',
    )
    expect(createSource).toContain('workspacePath: ownerTab.workspacePath')
    expect(createSource).toContain('agentShell.createTab(')
    expect(createSource).toContain('{ activate: false }')
    expect(createSource).not.toContain('flowSessionId')
    expect(
      createSource.indexOf(
        'agentShell.bindTabToWorkspace(ownerSessionId, workspacePath)',
      ),
    ).toBeLessThan(createSource.indexOf('agentShell.setPendingPostCreateFlow({'))
    expect(
      createSource.indexOf(
        'agentShell.bindTabToWorkspace(ownerSessionId, targetWorkspacePath)',
      ),
    ).toBeLessThan(createSource.indexOf('newProject(config)'))
    const handoffStart = createSource.indexOf('agentShell.setPendingPostCreateFlow({')
    const handoffEnd = createSource.indexOf('})', handoffStart)
    expect(createSource.slice(handoffStart, handoffEnd)).toContain('ownerSessionId,')
    expect(createSource.indexOf('agentShell.setPendingPostCreateFlow({')).toBeLessThan(
      createSource.indexOf('router.push({'),
    )
  })

  it('hosts the flow-scoped step configuration editor in a top-level dialog', () => {
    expect(source).not.toContain('@step-config=')
    expect(source).toContain('watch(stepConfigDialogRequestCount,')
    expect(source).toContain(':visible="showStepConfigDialog"')
    expect(source).toContain('@update:visible="updateStepConfigDialogVisibility"')
    expect(source).toContain('<WorkspaceStepConfigDialog')
    // No footer: the dialog closes via the header X / ESC through the same guard.
    expect(source).not.toContain('<template #footer>')
  })

  it('does not auto-open step configuration after agent workspace creation', () => {
    const createStart = source.indexOf('async function createWorkspaceFromAgent')
    const createEnd = source.indexOf('provide(agentWorkspaceSetupKey', createStart)
    const createSource = source.slice(createStart, createEnd)
    expect(createSource).not.toContain('requestOpenStepConfigAfterCreate')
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

describe('quick start resources', () => {
  it('delegates to deterministic project creation, workspace creation, and handoff', () => {
    expect(source).toContain('createProgrammaticQuickStart')
    expect(quickStartSource).toContain("path: '/projects'")
    expect(quickStartSource).toContain('await createManagedProject(')
    expect(quickStartSource).toContain(
      'await api.workspace.registerProjectRoot(projectRoot)',
    )
    expect(quickStartSource).toContain('await newProject(config, { shouldActivate })')
    expect(quickStartSource).toContain(
      'await syncProjectManagedWorkspace(config, config.directory)',
    )
    expect(quickStartSource).toContain("path: '/workspace/home'")
    expect(quickStartSource).toContain('quick_start_run.json')
  })

  it('has no simulated cursor, DOM queries, or timed walkthrough', () => {
    expect(source).not.toMatch(/quickStartCursor|driveQuickStartWorkspaceWizard/)
    expect(quickStartSource).not.toMatch(
      /querySelector|setTimeout|delay\(|showStepConfigDialog/,
    )
  })
})

describe('Help menu user guide', () => {
  it('activates the in-app UserGuidePanel from the Help menu action', () => {
    expect(source).toContain('const userGuide = useUserGuideStore()')
    const start = source.indexOf('const openDocumentation =')
    const end = source.indexOf('async function setZoomFactor', start)
    const handlerSource = source.slice(start, end)
    expect(handlerSource).toContain('userGuide.openPanel()')
    expect(handlerSource).not.toContain('openExternal')
  })
})
