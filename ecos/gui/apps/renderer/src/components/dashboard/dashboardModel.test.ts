import { describe, expect, it } from 'vitest'
import type { Project } from '@/types'
import {
  dashboardHistory,
  filterDashboardProjects,
  resolveResumeHero,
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
