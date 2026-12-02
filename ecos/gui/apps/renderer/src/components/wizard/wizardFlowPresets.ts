import { useI18n } from '@/i18n'
import { sameFlowStepName } from '@/api/type'

export type WorkspaceFlowScope = 'full' | 'quick' | 'custom'
export const commonClockNames = ['clk', 'clock', 'i_clk', 'sys_clk']

export function workspaceUtilizationHint(
  mode: 'width_height' | 'utilization_margin',
  utilization: number,
  width: number,
  height: number,
): string {
  const { t } = useI18n()
  if (mode === 'width_height') {
    return width > 0 && height > 0 && Number.isFinite(width * height)
      ? ''
      : t('invalidDieDimensions')
  }
  if (utilization > 0.7) return t('highUtilization')
  if (utilization < 0.1) return t('lowUtilization')
  return ''
}

export const flowPresets = [
  { id: 'full', label: 'fullFlow' },
  { id: 'quick', label: 'quickPrototype' },
  { id: 'custom', label: 'customFlowRange' },
] as const

export function initialFlowScope(
  start: string,
  end: string,
  reusesOutput: boolean,
): WorkspaceFlowScope {
  return reusesOutput || start !== 'Synthesis' || end !== 'Harden' ? 'custom' : 'full'
}

export function presetFlowRange(
  scope: Exclude<WorkspaceFlowScope, 'custom'>,
  names: readonly string[],
  currentStart: string,
  startDisabled: (name: string) => boolean,
  canChangeStart: boolean,
) {
  const start = canChangeStart ? names.find((name) => !startDisabled(name)) : currentStart
  const end =
    scope === 'quick'
      ? names.find((name) => sameFlowStepName(name, 'route'))
      : names[names.length - 1]
  if (
    !start ||
    !end ||
    names.indexOf(start) < 0 ||
    names.indexOf(start) > names.indexOf(end)
  )
    return null
  return { start, end }
}

export function flowStepsBetween(
  names: readonly string[],
  start: string,
  end: string,
): string[] {
  const startIndex = names.indexOf(start)
  const endIndex = names.indexOf(end)
  if (startIndex < 0 || endIndex < startIndex) return []
  return names.slice(startIndex, endIndex + 1)
}

export function clockPeriodNs(frequency: unknown): number | '' {
  const mhz = Number(frequency)
  return mhz > 0 ? Number((1000 / mhz).toPrecision(10)) : ''
}

export function clockFrequencyMhz(period: number | ''): number {
  return Number(period) > 0 ? 1000 / Number(period) : 0
}
