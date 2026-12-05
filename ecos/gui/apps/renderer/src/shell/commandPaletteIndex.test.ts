import { describe, expect, it } from 'vitest'
import en from '@/i18n/en'
import zhCN from '@/i18n/zh-CN'
import type { Project } from '@/types'
import {
  buildCommandIndex,
  commandGroups,
  rankCommands,
  type PaletteCommand,
} from './commandPaletteIndex'

function command(label: string, detail?: string, keywords?: string): PaletteCommand {
  return {
    id: label,
    label,
    detail,
    keywords,
    icon: '',
    group: 'navigation',
    action: { id: 'dashboard' },
  }
}

const workspace: Project = {
  id: 'gcd',
  name: 'GCD Flow',
  path: '/design/gcd',
  lastOpened: new Date(),
  topModule: 'gcd_core',
  pdk: 'ics55',
}
const translate = (key: keyof typeof en) => en[key]

describe('command ranking', () => {
  it('orders exact, prefix, substring, and subsequence matches and removes misses', () => {
    const commands = [
      'Floorplan',
      'Feed Line Output Wiring',
      'Data flow',
      'Flow dashboard',
      'Flow',
    ].map((label) => command(label))
    expect(rankCommands(commands, '  FLOW ').map(({ label }) => label)).toEqual([
      'Flow',
      'Flow dashboard',
      'Data flow',
      'Feed Line Output Wiring',
    ])
    expect(rankCommands(commands, '  ')).toEqual(commands)
    expect(rankCommands(commands, 'undefined')).toEqual([])
  })

  it('requires every token and considers label, detail, and keywords together', () => {
    const exact = command('GCD Flow')
    const across = command('Flow', '/projects/gcd')
    const keyword = command('Flow', undefined, 'related gcd search')
    expect(rankCommands([keyword, across, exact, command('GCD')], 'gcd    flow')).toEqual(
      [exact, across, keyword],
    )
    expect(rankCommands([command('Céramique Wafer')], 'ceramique')).toHaveLength(1)
  })

  it('keeps source order for tied matches', () => {
    const commands = [command('Flow 2'), command('Flow 1')]
    expect(rankCommands(commands, 'flow')).toEqual(commands)
  })
})

describe('command indexing', () => {
  it('includes recognized recents, all workspace actions, routes, presets and tools', () => {
    const missing = {
      ...workspace,
      id: 'stale',
      path: '/missing',
      workspaceRecognized: false,
    }
    const commands = buildCommandIndex({
      recentProjects: [workspace, missing],
      currentProject: workspace,
      dark: true,
      translate,
    })
    expect([...new Set(commands.map(({ group }) => group))]).toEqual(commandGroups)
    expect(
      commands
        .filter(({ group, action }) => group === 'workspace' && action.id !== 'workbench')
        .map(({ id }) => id),
    ).toEqual([
      'flow',
      'stepConfig',
      'workspaceProjects',
      'report',
      'files',
      'liveTerminal',
    ])
    expect(
      commands.filter(({ group }) => group === 'navigation').map(({ id }) => id),
    ).toEqual([
      'dashboard',
      'projects',
      'backend',
      'frontend',
      'resources',
      'mpc',
      'newBackend',
    ])
    expect(
      commands.filter(({ group }) => group === 'appearance').map(({ id }) => id),
    ).toEqual([
      'themeMode',
      'silicon-obsidian',
      'quantum-indigo',
      'foundry-emerald',
      'amber-litho',
      'rose-titanium',
      'glass-crystal',
      'glass-balanced',
      'glass-solid',
      'motion-fluid',
      'motion-calm',
    ])
    expect(commands.filter(({ group }) => group === 'tools').map(({ id }) => id)).toEqual(
      ['storage', 'doctor', 'terminal', 'shortcuts', 'tasks'],
    )
    expect(
      commands.filter(({ group }) => group === 'recent').map(({ action }) => action),
    ).toEqual([{ id: 'recent', project: workspace }])
    expect(rankCommands(commands, 'gcd flow')[0]?.id).toBe('recent:/design/gcd')
    expect(rankCommands(commands, 'storage cleanup')[0]?.id).toBe('storage')
    expect(rankCommands(commands, 'dark obsidian')[0]?.id).toBe('silicon-obsidian')
    expect(rankCommands(commands, 'crimson nova')[0]?.id).toBe('rose-titanium')
    expect(rankCommands(commands, 'glass solid')[0]?.action).toEqual({
      id: 'glassMaterial',
      level: 'solid',
    })
    expect(rankCommands(commands, 'calm motion')[0]?.action).toEqual({
      id: 'appearanceMotion',
      level: 'calm',
    })
    expect(rankCommands(commands, 'ics55 gcd_core')[0]?.id).toBe('recent:/design/gcd')
  })

  it('omits workspace commands without a workspace and indexes English in Chinese', () => {
    const commands = buildCommandIndex({
      recentProjects: [],
      dark: false,
      translate: (key) => (zhCN as Partial<typeof en>)[key] ?? en[key],
      searchLabel: translate,
    })
    expect(
      commands.some(({ group }) => group === 'workspace' || group === 'recent'),
    ).toBe(false)
    expect(rankCommands(commands, '命令 en')).toEqual([])
    expect(rankCommands(commands, 'obsidian')[0]?.label).toBe(
      zhCN['themePreset-silicon-obsidian-light'],
    )
    expect(commands.find(({ id }) => id === 'themeMode')?.label).toBe(
      zhCN.themeSwitchToDark,
    )
  })
})

it('indexes every workbench destination only for a backend workspace', () => {
  const options = {
    recentProjects: [],
    currentProject: workspace,
    dark: false,
    translate,
  }
  const commands = buildCommandIndex(options)
  expect(
    commands
      .filter(({ action }) => action.id === 'workbench')
      .map(({ action }) => action),
  ).toEqual([
    { id: 'workbench', tab: 'flow' },
    { id: 'workbench', tab: 'logs' },
    ...['qor', 'timing', 'drc', 'power', 'checklist', 'trends'].map((analysis) => ({
      id: 'workbench',
      tab: 'analysis',
      analysis,
    })),
    ...['params', 'layout', 'iterations', 'signoff'].map((tab) => ({
      id: 'workbench',
      tab,
    })),
  ])
  const frontend = buildCommandIndex({
    ...options,
    currentProject: { ...workspace, designTool: 'frontend' },
    flowSteps: [{ stepId: 'cts', name: 'Clock Tree Synthesis' }],
  })
  expect(frontend.some(({ action }) => action.id === 'workbench')).toBe(false)
})

it.each([
  ['cts', 'CTS', 'Clock Tree Synthesis'],
  ['placement', 'place', 'Place'],
  ['sta', 'sta', 'Static Timing Analysis'],
  ['drc', 'drc', 'Design Rule Check'],
  ['routing', 'route', 'Route'],
])('ranks %s as a direct workspace flow step', (query, stepId, name) => {
  const commands = buildCommandIndex({
    recentProjects: [],
    currentProject: workspace,
    dark: true,
    translate,
    flowSteps: [{ stepId, name }],
  })
  expect(rankCommands(commands, query)[0]?.action).toEqual({
    id: 'workbench',
    tab: 'flow',
    step: stepId,
  })
})
