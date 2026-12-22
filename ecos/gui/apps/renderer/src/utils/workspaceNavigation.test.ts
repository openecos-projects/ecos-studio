import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearLastActiveWorkspaceRoute,
  clearWorkspaceManagementReturnRoute,
  consumeWorkspaceManagementReturnRoute,
  consumeWorkspaceWizardRequest,
  beginWorkspaceCreation,
  finishWorkspaceCreation,
  formatRetainedWorkspaceLabel,
  getLastActiveWorkspaceRoute,
  rememberLastActiveWorkspaceRoute,
  rememberWorkspaceManagementReturnRoute,
  requestWorkspaceWizard,
  useWorkspaceCreation,
} from './workspaceNavigation'

describe('workspace navigation context', () => {
  beforeEach(() => {
    clearLastActiveWorkspaceRoute()
    clearWorkspaceManagementReturnRoute()
    consumeWorkspaceWizardRequest()
    const pendingCreation = useWorkspaceCreation().value
    if (pendingCreation) finishWorkspaceCreation(pendingCreation.token)
  })

  it('round-trips the exact workspace route without sharing mutable query arrays', () => {
    const query = { projectRoot: '/work/demo', workspaceId: 'ws_0001' }
    rememberWorkspaceManagementReturnRoute({
      path: '/workspace/floorplan',
      query,
      params: { step: 'floorplan' },
    })
    query.workspaceId = 'changed'

    expect(consumeWorkspaceManagementReturnRoute()).toEqual({
      path: '/workspace/floorplan',
      query: { projectRoot: '/work/demo', workspaceId: 'ws_0001' },
      params: { step: 'floorplan' },
    })
    expect(consumeWorkspaceManagementReturnRoute()).toBeNull()
  })

  it('ignores standalone and management routes as return targets', () => {
    rememberWorkspaceManagementReturnRoute({ path: '/projects', query: {} })
    rememberWorkspaceManagementReturnRoute({ path: '/workspace/projects', query: {} })
    expect(consumeWorkspaceManagementReturnRoute()).toBeNull()
  })

  it('remembers and restores the last active workspace route for the matching workspace', () => {
    const query = {
      projectRoot: '/work/demo',
      workspaceId: 'ws_0001',
      tab: 'analysis',
      analysisTab: 'timing',
    }
    rememberLastActiveWorkspaceRoute(
      { path: '/workspace/home', query },
      '/work/demo/ws_0001/',
    )
    query.tab = 'mutated'

    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0001')).toEqual({
      path: '/workspace/home',
      query: {
        projectRoot: '/work/demo',
        workspaceId: 'ws_0001',
        tab: 'analysis',
        analysisTab: 'timing',
      },
    })
    // Subsequent lookups remain intact (non-consuming) and match only the owning workspace.
    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0002')).toBeNull()
    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0001')).toEqual({
      path: '/workspace/home',
      query: {
        projectRoot: '/work/demo',
        workspaceId: 'ws_0001',
        tab: 'analysis',
        analysisTab: 'timing',
      },
    })

    // Non-active routes do not overwrite the remembered active workspace sub-route.
    rememberLastActiveWorkspaceRoute(
      { path: '/projects', query: { projectRoot: '/work/other' } },
      '/work/demo/ws_0001',
    )
    rememberLastActiveWorkspaceRoute(
      { path: '/workspace/projects', query: {} },
      '/work/demo/ws_0001',
    )
    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0001')).toEqual({
      path: '/workspace/home',
      query: {
        projectRoot: '/work/demo',
        workspaceId: 'ws_0001',
        tab: 'analysis',
        analysisTab: 'timing',
      },
    })

    rememberLastActiveWorkspaceRoute(
      { path: '/workspace/autopilot', query: { session: 'run-42' } },
      '/work/demo/ws_0001',
    )
    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0001')).toEqual({
      path: '/workspace/autopilot',
      query: { session: 'run-42' },
    })

    clearLastActiveWorkspaceRoute()
    expect(getLastActiveWorkspaceRoute('/work/demo/ws_0001')).toBeNull()
  })

  it('formats retained workspace labels from workspace paths, manifest owners, or fallback names', () => {
    expect(
      formatRetainedWorkspaceLabel({
        workspacePath: '/work/gcd/ws_0036',
        fallbackName: 'ws_0036',
      }),
    ).toBe('gcd / ws_0036')
    expect(
      formatRetainedWorkspaceLabel({
        workspacePath: '/work/gcd/ws_0036/',
        fallbackName: 'ws_0036',
        owner: 'CustomGcd',
      }),
    ).toBe('CustomGcd / ws_0036')
    expect(
      formatRetainedWorkspaceLabel({
        workspacePath: null,
        fallbackName: 'standalone_ws',
      }),
    ).toBe('standalone_ws')
    expect(formatRetainedWorkspaceLabel({ workspacePath: '', fallbackName: '' })).toBe('')
  })

  it('passes a workspace wizard request through the app shell', () => {
    requestWorkspaceWizard({
      initialConfig: {
        directory: '/work/demo/ws_0002',
        managedWorkspaceRoot: '/work/demo',
        lockWorkspaceDirectory: true,
      },
    })

    expect(consumeWorkspaceWizardRequest()).toEqual({
      initialConfig: {
        directory: '/work/demo/ws_0002',
        managedWorkspaceRoot: '/work/demo',
        lockWorkspaceDirectory: true,
      },
    })
    expect(consumeWorkspaceWizardRequest()).toBeNull()
  })

  it('allows one pending creation and ignores stale completion tokens', () => {
    const firstToken = beginWorkspaceCreation('/work/demo/ws_0001')
    expect(firstToken).toBeTypeOf('number')
    expect(beginWorkspaceCreation('/work/demo/ws_0002')).toBeNull()

    finishWorkspaceCreation(firstToken! + 1)
    expect(useWorkspaceCreation().value).toEqual({
      targetPath: '/work/demo/ws_0001',
      token: firstToken,
    })

    finishWorkspaceCreation(firstToken!)
    expect(useWorkspaceCreation().value).toBeNull()
  })
})
