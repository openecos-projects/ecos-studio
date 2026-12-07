import type { MessageKey } from '@/i18n'
import { isCtsMaxFanout } from '@ecos-studio/shared'

export function wizardCanProceed(
  step: number,
  projectAndInputsReady: boolean,
  designAndPdkReady: boolean,
  runnableStepCount: number,
): boolean {
  if (!projectAndInputsReady) return false
  if (step === 1) return true
  if (!designAndPdkReady) return false
  return step === 2 || runnableStepCount > 0
}

export function workspaceSpecsReady(
  params: Record<string, unknown>,
  options: {
    topModuleReady: boolean
    staParallelCornerLimit: number | null
    dieAreaMode: 'width_height' | 'utilization_margin'
    mpcDieAreaError: boolean
  },
): boolean {
  const corners = Number(params.sta_max_parallel_corners ?? 1)
  if (
    !String(params.design || '').trim() ||
    !options.topModuleReady ||
    !String(params.clock || '').trim() ||
    !(Number(params.frequency_max) > 0) ||
    !isCtsMaxFanout(params.max_fanout) ||
    !Number.isInteger(corners) ||
    corners < 1 ||
    (options.staParallelCornerLimit !== null && corners > options.staParallelCornerLimit)
  )
    return false

  const density = Number(params.target_density)
  const overflow = Number(params.target_overflow)
  if (!(density >= 0.1 && density <= 1 && overflow > 0 && overflow <= 1)) return false
  if (options.dieAreaMode === 'width_height') {
    return (
      Number(params.die_width) > 0 &&
      Number(params.die_height) > 0 &&
      !options.mpcDieAreaError
    )
  }
  const utilization = Number(params.utilization ?? params.utilitization)
  const margin = Number(params.margin)
  return utilization > 0 && utilization <= 1 && Number.isFinite(margin) && margin >= 0
}

export function buildWizardSummary(
  input: {
    project: string
    workspace: string
    source:
      | { kind: 'rtl'; count: number }
      | { kind: 'filelist' }
      | { kind: 'netlist'; path: string }
    topModule: string
    clock: string
    frequencyMhz: number | ''
    pdk: string
    start: string
    end: string
  },
  t: (key: MessageKey) => string,
) {
  const source = input.source
  return [
    { label: t('summaryProject'), value: input.project },
    { label: t('summaryWorkspace'), value: input.workspace },
    {
      label: t(source.kind === 'netlist' ? 'summaryNetlist' : 'summaryRtl'),
      value:
        source.kind === 'filelist'
          ? t('rtlFilelist')
          : source.kind === 'rtl'
            ? String(source.count)
            : source.path,
    },
    { label: t('topModule'), value: input.topModule },
    {
      label: t('summaryClock'),
      value: `${input.clock || '—'} · ${input.frequencyMhz || '—'} MHz`,
    },
    { label: 'PDK', value: input.pdk },
    { label: t('flowScope'), value: `${input.start} → ${input.end}` },
  ]
}
