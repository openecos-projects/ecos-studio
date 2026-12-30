import { describe, expect, it } from 'vitest'
import type { Project } from '@/types'
import {
  buildDashboardAttentionQueue,
  dashboardHistory,
  groupDashboardProjects,
  filterDashboardProjects,
  resolveResumeHero,
  summarizeDashboardOverview,
  summarizeResourceReadiness,
  type DashboardFilter,
} from './dashboardModel'

function project(name: string, overrides: Partial<Project> = {}): Project {
  return { id: name, name, path: `/work/${name}`, lastOpened: new Date(), ...overrides }
}

const gcd = project('GCD', { pdk: 'ics55', topModule: 'gcd_core', status: 'failed' })
const orca = project('Orca', { designTool: 'frontend', status: 'success' })
const missing = project('Missing', { workspaceRecognized: false })
const warning = project('PLL', { status: 'warning' })
const idle = project('Idle')
const operation = {
  workspaceDirectory: '/work/GCD/',
  workspaceId: 'gcd',
  state: 'running',
  currentStep: 'Routing',
  step: 'place',
} as const

describe('dashboard resume', () => {
  it('prioritizes the first running operation over the current workspace and recent history', () => {
    expect(
      resolveResumeHero({
        activeOperations: [
          { ...operation, state: 'queued' },
          operation,
          { ...operation, workspaceDirectory: orca.path },
        ],
        currentProject: orca,
        recentProjects: [missing, gcd],
      }),
    ).toEqual({
      kind: 'running',
      title: 'GCD',
      path: '/work/GCD/',
      stepLabel: 'Routing',
      project: gcd,
    })
  })

  it('uses current project information for a matching operation and falls back to the requested step', () => {
    expect(
      resolveResumeHero({
        activeOperations: [{ ...operation, currentStep: '' }],
        currentProject: gcd,
        recentProjects: [],
      }),
    ).toMatchObject({ kind: 'running', stepLabel: 'place', project: gcd })
  })

  it('can resume an external running workspace absent from the local history', () => {
    expect(
      resolveResumeHero({
        activeOperations: [
          {
            ...operation,
            workspaceDirectory: 'C:\\designs\\chip',
            currentStep: '',
            step: '',
          },
        ],
        recentProjects: [],
      }),
    ).toMatchObject({
      kind: 'running',
      title: 'chip',
      project: { id: 'gcd', path: 'C:\\designs\\chip' },
    })
  })

  it('uses the current project first, then recognized recents, then onboarding', () => {
    const activeOperations = [{ ...operation, state: 'queued' as const }]
    expect(
      resolveResumeHero({
        activeOperations,
        currentProject: orca,
        recentProjects: [gcd],
      }),
    ).toEqual({ kind: 'current', project: orca })
    expect(
      resolveResumeHero({ activeOperations, recentProjects: [missing, gcd, orca] }),
    ).toEqual({ kind: 'recent', project: gcd })
    expect(
      resolveResumeHero({
        activeOperations,
        currentProject: missing,
        recentProjects: [missing],
      }),
    ).toBeNull()
  })
})

it('promotes active work into history and deduplicates the same workspace path', () => {
  const resume = { kind: 'current', project: gcd } as const
  expect(dashboardHistory([], resume)).toEqual([gcd])
  expect(dashboardHistory([orca, { ...missing, path: `${gcd.path}/` }], resume)).toEqual([
    gcd,
    orca,
  ])
  expect(dashboardHistory([missing], null)).toEqual([missing])
})

describe('dashboard filtering', () => {
  const projects = [gcd, orca, missing, warning, idle]
  const runningPaths = new Set(['/work/GCD/', missing.path])

  it('annotates live, completed, unavailable, failed and idle states with CTAs', () => {
    expect(
      filterDashboardProjects(projects, { query: '', filter: 'all', runningPaths }),
    ).toEqual([
      { project: gcd, isRunning: true, statusTone: 'running', action: 'view_running' },
      { project: orca, isRunning: false, statusTone: 'completed', action: 'open' },
      { project: missing, isRunning: false, statusTone: 'unavailable', action: 'open' },
      { project: warning, isRunning: false, statusTone: 'error', action: 'debug_failed' },
      { project: idle, isRunning: false, statusTone: 'idle', action: 'open' },
    ])
  })

  it.each([
    ['running', ['GCD']],
    ['issues', ['Missing', 'PLL']],
    ['completed', ['Orca']],
    ['backend', ['GCD', 'Missing', 'PLL', 'Idle']],
    ['frontend', ['Orca']],
  ] satisfies [DashboardFilter, string[]][])(
    'filters %s without reordering',
    (filter, expected) => {
      expect(
        filterDashboardProjects(projects, { query: '', filter, runningPaths }).map(
          ({ project }) => project.name,
        ),
      ).toEqual(expected)
    },
  )

  it('uses the frontend runtime status when no backend operation is projected', () => {
    const frontend = { ...orca, status: 'running' } as const
    expect(
      filterDashboardProjects([frontend], {
        query: '',
        filter: 'running',
        runningPaths: new Set(),
      }),
    ).toEqual([
      {
        project: frontend,
        isRunning: true,
        statusTone: 'running',
        action: 'view_running',
      },
    ])
  })

  it('searches name, path, top module and PDK case-insensitively and combines with the filter', () => {
    expect(
      filterDashboardProjects(projects, {
        query: '  Gcd_Core   ICS55 /work/gcd  ',
        filter: 'issues',
        runningPaths: new Set(),
      }),
    ).toMatchObject([{ project: gcd, action: 'debug_failed' }])
    expect(
      filterDashboardProjects(projects, {
        query: 'orca',
        filter: 'backend',
        runningPaths,
      }),
    ).toEqual([])
  })
})

describe('resource readiness', () => {
  it('distinguishes empty, loading, and unavailable inventory', () => {
    expect(summarizeResourceReadiness(undefined)).toMatchObject({ status: 'loading' })
    expect(summarizeResourceReadiness([])).toEqual({
      installed: 0,
      missing: 0,
      updates: 0,
      attention: 0,
      status: 'ready',
    })
    expect(
      summarizeResourceReadiness([{ status: 'installed' }], 'offline'),
    ).toMatchObject({ installed: 0, status: 'unavailable' })
  })

  it('counts resource states and treats transitional states separately', () => {
    expect(
      summarizeResourceReadiness([
        { status: 'installed' },
        { status: 'available' },
        { status: 'missing' },
        { status: 'update_available' },
        { status: 'invalid' },
        { status: 'error' },
        { status: 'installing' },
      ]),
    ).toEqual({ installed: 1, missing: 2, updates: 1, attention: 2, status: 'attention' })
  })
})

describe('project grouping', () => {
  const projectContexts = new Map(
    [gcd, idle, warning].map(({ path }) => [path, { projectRoot: '/designs/core/' }]),
  )

  it('deduplicates paths and prioritizes live work, then the first recognized issue', () => {
    const ready = { ...idle, completedSteps: 11, totalSteps: 8 }
    const duplicate = { ...gcd, path: `${gcd.path}/`, status: 'success' as const }
    const projects = [ready, gcd, duplicate, warning, orca, missing]
    const live = groupDashboardProjects(projects, {
      projectContexts,
      runningPaths: new Set([ready.path + '/']),
    })
    expect(live.totalProjects).toBe(3)
    expect(live.groups[0]).toMatchObject({
      id: '/designs/core/',
      name: 'core',
      projectRoot: '/designs/core/',
      workspaceCount: 3,
      workspaces: [ready, gcd, warning],
      primaryWorkspace: ready,
      statusTone: 'running',
      action: 'view_running',
      progressPercent: 100,
    })
    const { groups } = groupDashboardProjects(projects, {
      projectContexts,
      runningPaths: new Set(),
    })
    expect(groups.find(({ name }) => name === 'core')).toMatchObject({
      primaryWorkspace: gcd,
      statusTone: 'error',
      action: 'debug_failed',
      pdk: 'ics55',
      topModule: 'gcd_core',
    })
    expect(groups.find(({ name }) => name === 'Orca')).toMatchObject({
      id: orca.path,
      projectRoot: null,
      designTool: 'frontend',
      statusTone: 'completed',
    })
    expect(groups.find(({ name }) => name === 'Missing')).toMatchObject({
      statusTone: 'unavailable',
    })
  })

  it('skips unrecognized rows when choosing a primary and sorts by its last-opened date', () => {
    const old = project('old', { lastOpened: new Date(0), totalSteps: 0 })
    const newest = project('new', {
      lastOpened: new Date(10),
      completedSteps: -1,
      totalSteps: 5,
    })
    const contexts = new Map(
      [missing, old].map(({ path }) => [
        path,
        { projectRoot: '/designs/core', projectName: 'Managed Core' },
      ]),
    )
    const { groups, totalProjects } = groupDashboardProjects([missing, old, newest], {
      projectContexts: contexts,
      runningPaths: new Set(),
      limit: 2,
    })
    expect(totalProjects).toBe(2)
    expect(groups[0]).toMatchObject({ name: 'new', progressPercent: 0 })
    expect(groups[1]).toMatchObject({
      name: 'Managed Core',
      primaryWorkspace: old,
      statusTone: 'idle',
      progressPercent: null,
    })
  })

  it('preserves total projects when truncating the cards', () => {
    const projects = Array.from({ length: 8 }, (_, index) => project(String(index)))
    expect(
      groupDashboardProjects(projects, { runningPaths: new Set() }).groups,
    ).toHaveLength(6)
    expect(
      groupDashboardProjects(projects, { runningPaths: new Set(), limit: 0 }),
    ).toEqual({
      groups: [],
      totalProjects: 8,
    })
  })
})

describe('dashboard attention', () => {
  const completedOperation = {
    ...operation,
    state: 'succeeded' as const,
    workspaceDirectory: orca.path,
  }
  const input = {
    activeOperations: [
      completedOperation,
      { ...completedOperation, workspaceDirectory: '' },
      operation,
      { ...operation, workspaceDirectory: gcd.path },
      { ...completedOperation, workspaceDirectory: warning.path },
    ],
    recentProjects: [gcd, { ...missing, status: 'failed' as const }, warning, orca, idle],
    runningPaths: new Set<string>(),
  }

  it('ranks live runs ahead of issues and completed operations, once per normalized path', () => {
    expect(buildDashboardAttentionQueue(input)).toEqual([
      { kind: 'running', project: gcd, action: 'view_running', stepLabel: 'Routing' },
      { kind: 'issue', project: warning, action: 'debug_failed', stepLabel: '' },
      { kind: 'completed', project: orca, action: 'open', stepLabel: 'Routing' },
    ])
    expect(buildDashboardAttentionQueue({ ...input, limit: 2 })).toHaveLength(2)
  })

  it('keeps a failed recent snapshot when the current workspace lacks status', () => {
    const current = project('ws_signoff')
    const recentProjects = dashboardHistory(
      [{ ...current, status: 'failed', currentStep: 'STA' }],
      { kind: 'current', project: current },
    )
    expect(
      buildDashboardAttentionQueue({ ...input, activeOperations: [], recentProjects }),
    ).toMatchObject([{ kind: 'issue', action: 'debug_failed', stepLabel: 'STA' }])
  })

  it('shows failed operations before history refresh and drops superseded failures', () => {
    const failed = {
      ...operation,
      workspaceDirectory: '/eth_top/ws_signoff',
      currentStep: 'STA',
      state: 'failed' as const,
    }
    const activity = { ...input, recentProjects: [], activeOperations: [failed] }
    expect(buildDashboardAttentionQueue(activity)).toMatchObject([
      {
        kind: 'issue',
        project: { name: 'ws_signoff' },
        stepLabel: 'STA',
        action: 'debug_failed',
      },
    ])
    expect(
      buildDashboardAttentionQueue({
        ...activity,
        activeOperations: [{ ...failed, state: 'cancelled' }, failed],
      }),
    ).toEqual([])
  })

  it.each(['succeeded', 'cancelled'] as const)(
    'drops a stale failed history row after a %s retry',
    (state) => {
      const activity = {
        ...input,
        recentProjects: [gcd],
        activeOperations: [
          { ...operation, state },
          { ...operation, state: 'failed' as const },
        ],
      }
      expect(buildDashboardAttentionQueue(activity).map(({ kind }) => kind)).toEqual(
        state === 'succeeded' ? ['completed'] : [],
      )
      expect(
        summarizeDashboardOverview({ ...activity, totalProjects: 1 }).attentionCount,
      ).toBe(0)
    },
  )

  it('includes workspace-only runs and live work outside of history', () => {
    const running = { ...idle, currentStep: 'cts' }
    const unknown = { ...operation, workspaceDirectory: '/external/ws/' }
    const items = buildDashboardAttentionQueue({
      activeOperations: [unknown],
      recentProjects: [running],
      runningPaths: new Set([running.path + '/']),
    })
    expect(items).toMatchObject([
      { kind: 'running', project: { name: 'ws', path: '/external/ws/' } },
      { kind: 'running', project: running, stepLabel: 'cts' },
    ])
  })

  it('counts all distinct live, attention, and completed workspaces beyond the panel limit', () => {
    expect(
      summarizeDashboardOverview({
        ...input,
        recentProjects: [
          ...input.recentProjects,
          project('done', { status: 'success' }),
          project('error1', { status: 'failed' }),
          project('error2', { status: 'failed' }),
        ],
        totalProjects: 5,
      }),
    ).toEqual({ projectCount: 5, runningCount: 1, attentionCount: 3, completedCount: 2 })
  })
})

it('excludes optional CPU simulation and archived PDKs from core readiness', () => {
  expect(
    summarizeResourceReadiness([
      { status: 'missing', ecosup_suite: 'cpu-sim' },
      { status: 'invalid', pdk_origin: 'ecosup-archived' },
      { status: 'installed' },
    ]),
  ).toEqual({ installed: 1, missing: 0, attention: 0, updates: 0, status: 'ready' })
})

it('does not count a cancelled workspace in Start Hub attention', () => {
  const activity = {
    activeOperations: [{ ...operation, state: 'cancelled' as const }],
    recentProjects: [{ ...gcd, status: 'cancelled' as const }],
    runningPaths: new Set<string>(),
  }
  expect(buildDashboardAttentionQueue(activity)).toEqual([])
  expect(
    summarizeDashboardOverview({ ...activity, totalProjects: 1 }).attentionCount,
  ).toBe(0)
})
