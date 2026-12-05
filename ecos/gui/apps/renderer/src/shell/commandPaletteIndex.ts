import { eccFlowStepKey, type FlowStepSummary } from '@ecos-studio/shared'
import type {
  AnalysisTab,
  WorkbenchTab,
} from '@/components/workbench-v2/workbenchNavigation'
import type { MessageKey } from '@/i18n'
import {
  glassLevels,
  motionLevels,
  type GlassLevel,
  type MotionLevel,
  type ThemePresetId,
} from '@/styles/themePresets'
import type { Project } from '@/types'

export const commandGroups = [
  'recent',
  'workspace',
  'navigation',
  'appearance',
  'tools',
] as const
type CommandGroup = (typeof commandGroups)[number]

const workspaceCommands = [
  ['flow', 'shellFlowDashboard', 'ri-flow-chart', 'workspace gcd flow'],
  ['stepConfig', 'shellStepConfig', 'ri-settings-3-line', 'configure parameters'],
  ['workspaceProjects', 'shellOpenProjectHub', 'ri-folder-chart-line', 'projects'],
  ['report', 'shellExportReport', 'ri-file-chart-line', 'summary metrics'],
  ['files', 'shellDesignFiles', 'ri-file-code-line', 'sources rtl'],
  ['liveTerminal', 'shellLiveTerminal', 'ri-terminal-box-line', 'workspace console'],
] as const

const workbenchCommands = [
  ['flow', 'shellTabFlow', 'ri-flow-chart', 'dag flow steps'],
  ['logs', 'shellTabLogs', 'ri-terminal-box-line', 'live logs'],
  ['analysis', 'shellTabQor', 'ri-bar-chart-box-line', 'engineering qor metrics', 'qor'],
  ['analysis', 'shellTabTiming', 'ri-timer-line', 'timing sta setup hold', 'timing'],
  ['analysis', 'shellTabDrc', 'ri-shield-check-line', 'drc antenna lvs', 'drc'],
  ['analysis', 'shellTabPower', 'ri-flashlight-line', 'rcx power emir', 'power'],
  ['analysis', 'shellTabChecklist', 'ri-list-check-3', 'signoff gates', 'checklist'],
  [
    'analysis',
    'shellTabTrends',
    'ri-line-chart-line',
    'step db trends resources',
    'trends',
  ],
  ['params', 'shellTabParameters', 'ri-settings-3-line', 'parameters ppa recipes'],
  ['layout', 'shellTabLayout', 'ri-layout-grid-line', 'floorplan layout viewer'],
  ['iterations', 'shellTabIterations', 'ri-history-line', 'iterations snapshots runs'],
  ['signoff', 'shellTabSignoff', 'ri-verified-badge-line', 'signoff center'],
] as const satisfies readonly (readonly [
  WorkbenchTab,
  MessageKey,
  string,
  string,
  AnalysisTab?,
])[]

const navigationCommands = [
  ['dashboard', 'shellDashboard', 'ri-home-5-line', 'home'],
  ['projects', 'shellProjectHub', 'ri-folder-chart-line', 'projects'],
  ['backend', 'shellBackend', 'ri-cpu-line', 'ecc synthesis place route gds'],
  ['frontend', 'shellFrontend', 'ri-code-s-slash-line', 'ecc-fe rtl verilog'],
  ['resources', 'shellResourceManager', 'ri-tools-line', 'pdk tools'],
  ['mpc', 'shellMpcResources', 'ri-layout-grid-line', 'templates'],
  ['newBackend', 'shellNewBackend', 'ri-add-line', 'new create wizard'],
] as const

const toolCommands = [
  ['storage', 'shellLocalStorage', 'ri-hard-drive-2-line', 'disk space cache cleanup'],
  ['doctor', 'shellRunDoctor', 'ri-stethoscope-line', 'diagnostics check environment'],
  ['terminal', 'shellToggleTerminal', 'ri-terminal-box-line', 'console shell', 'Ctrl+`'],
  ['shortcuts', 'shellShowShortcuts', 'ri-keyboard-line', 'key bindings help', '?'],
  ['tasks', 'shellOpenTasks', 'ri-progress-3-line', 'jobs running'],
] as const

export const shellThemePresets = {
  'silicon-obsidian': 'themePreset-silicon-obsidian-dark',
  'quantum-indigo': 'themePreset-quantum-indigo-dark',
  'foundry-emerald': 'themePreset-foundry-emerald-dark',
  'amber-litho': 'themePreset-amber-litho-dark',
  'rose-titanium': 'themePreset-rose-titanium-dark',
} as const satisfies Record<ThemePresetId, MessageKey>

export type StaticCommandId =
  | (typeof workspaceCommands)[number][0]
  | (typeof navigationCommands)[number][0]
  | (typeof toolCommands)[number][0]
  | 'themeMode'
  | ThemePresetId

export interface PaletteCommand {
  id: string
  group: CommandGroup
  label: string
  detail?: string
  keywords?: string
  shortcut?: string
  icon: string
  action:
    | { id: StaticCommandId }
    | { id: 'glassMaterial'; level: GlassLevel }
    | { id: 'appearanceMotion'; level: MotionLevel }
    | { id: 'recent'; project: Project }
    | { id: 'workbench'; tab: WorkbenchTab; analysis?: AnalysisTab; step?: string }
}

export function buildCommandIndex(options: {
  recentProjects: readonly Project[]
  currentProject?: Project | null
  flowSteps?: readonly Pick<FlowStepSummary, 'stepId' | 'name'>[]
  dark: boolean
  translate: (key: MessageKey) => string
  searchLabel?: (key: MessageKey) => string
}): PaletteCommand[] {
  const { currentProject, translate, searchLabel = translate } = options
  const recent = options.recentProjects
    .filter((project) => project.workspaceRecognized !== false)
    .map(
      (project): PaletteCommand => ({
        id: `recent:${project.path}`,
        group: 'recent',
        label: project.name,
        detail: project.path,
        keywords: `workspace ${project.designTool ?? 'backend'} ${project.topModule ?? ''} ${project.pdk ?? ''}`,
        icon: 'ri-history-line',
        action: { id: 'recent', project },
      }),
    )

  const make = (
    group: CommandGroup,
    [id, label, icon, keywords, shortcut]: readonly [
      StaticCommandId,
      MessageKey,
      string,
      string?,
      string?,
    ],
    detail?: string,
  ): PaletteCommand => {
    return {
      id,
      group,
      label: translate(label),
      detail,
      keywords: [searchLabel(label), keywords].filter(Boolean).join(' '),
      shortcut,
      icon,
      action: { id },
    }
  }

  const workbench: PaletteCommand[] = []
  if (currentProject && currentProject.designTool !== 'frontend') {
    for (const [tab, label, icon, keywords, analysis] of workbenchCommands) {
      workbench.push({
        id: `workbench:${analysis ?? tab}`,
        group: 'workspace',
        label: translate(label),
        detail: currentProject.name,
        icon,
        keywords: [searchLabel(label), keywords].join(' '),
        action: { id: 'workbench', tab, analysis },
      })
    }
    for (const { stepId, name } of options.flowSteps ?? []) {
      const aliases = `${eccFlowStepKey(stepId)} ${stepId.replace(/([a-z])([A-Z])/g, '$1 $2')}`
      workbench.push({
        id: `step:${stepId}`,
        group: 'workspace',
        label: name || stepId,
        detail: `${translate('shellTabFlow')} · ${currentProject.name}`,
        keywords: `${stepId} ${aliases} ${name} ${searchLabel('shellTabFlow')}`,
        icon: 'ri-node-tree',
        action: { id: 'workbench', tab: 'flow', step: stepId },
      })
    }
  }

  return [
    ...recent,
    ...workbench,
    ...(currentProject
      ? workspaceCommands.map((entry) => make('workspace', entry, currentProject.name))
      : []),
    ...navigationCommands.map((entry) => make('navigation', entry)),
    make('appearance', [
      'themeMode',
      options.dark ? 'themeSwitchToLight' : 'themeSwitchToDark',
      'ri-contrast-2-line',
      'theme toggle light dark',
    ]),
    ...Object.entries(shellThemePresets).map(([id, darkLabel]) => {
      const lightLabel = `themePreset-${id as ThemePresetId}-light` as const
      return make('appearance', [
        id as ThemePresetId,
        options.dark ? darkLabel : lightLabel,
        'ri-palette-line',
        `theme preset light dark ${id} ${searchLabel(darkLabel)} ${searchLabel(lightLabel)}`,
      ])
    }),
    ...glassLevels.map(
      (level): PaletteCommand => ({
        id: `glass-${level}`,
        group: 'appearance',
        label: translate(`themeCommand-${level}`),
        keywords: `glass material transparency ${level}`,
        icon: 'ri-stack-line',
        action: { id: 'glassMaterial', level },
      }),
    ),
    ...motionLevels.map(
      (level): PaletteCommand => ({
        id: `motion-${level}`,
        group: 'appearance',
        label: translate(`themeCommand-${level}`),
        keywords: `motion animation ${level}`,
        icon: 'ri-pulse-line',
        action: { id: 'appearanceMotion', level },
      }),
    ),
    ...toolCommands.map((entry) => make('tools', entry)),
  ]
}

function normalize(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()
}

function matchToken(token: string, field: string): number {
  if (token === field) return 400
  if (field.startsWith(token)) return 300
  if (field.includes(token)) return 200
  let matched = 0
  for (let index = 0; index < field.length; index += 1) {
    if (field[index] === token[matched]) matched += 1
    if (matched === token.length) return 100
  }
  return 0
}

export function rankCommands(
  commands: readonly PaletteCommand[],
  query: string,
): PaletteCommand[] {
  const normalizedQuery = normalize(query).replace(/\s+/g, ' ')
  if (!normalizedQuery) return [...commands]
  const tokens = normalizedQuery.split(' ')
  return commands
    .map((command) => {
      const label = normalize(command.label)
      const fields = [
        label,
        normalize(command.detail ?? ''),
        normalize(command.keywords ?? ''),
        ...(command.action.id === 'workbench' && command.action.step
          ? [normalize(command.action.step), eccFlowStepKey(command.action.step)]
          : []),
      ]
      let score = 0
      for (const token of tokens) {
        const best = Math.max(
          ...fields.map((field, index) => {
            const match = matchToken(token, field)
            return match ? match - index * 10 : 0
          }),
        )
        if (!best) return { command, score: 0 }
        score += best
      }
      if (tokens.length > 1) score += matchToken(normalizedQuery, label)
      return { command, score }
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ command }) => command)
}
