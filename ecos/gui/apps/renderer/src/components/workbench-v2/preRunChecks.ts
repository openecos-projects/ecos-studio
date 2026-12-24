import type { WorkbenchTab } from './workbenchNavigation'

export interface PreRunIssue {
  id: string
  severity: 'error' | 'warning'
  title: string
  message: string
  actionLabel: string
  targetTab: WorkbenchTab
}

export interface PreRunConfiguration {
  pdk?: string | null
  pdkResolved?: boolean
  pdkRoot?: string
  topModule?: string | null
  rtlSources?: readonly string[]
  rtlFilelist?: string | null
  inputMode?: 'rtl' | 'def' | 'postSynthesis'
  clock?: string
  frequencyMhz?: number | null
  sdcText?: string | null
  freshness?: string
  hasExecutedSteps?: boolean
  manualMacroGate?: boolean
  hasConfiguredMacroPlacements?: boolean
  dieAreaMode?: 'width_height' | 'utilization_margin'
  coreUtil?: number | null
  targetDensity?: number | null
}

// An SDC can contain generated/secondary clocks. Compare matching primary
// create_clock commands only and leave Tcl expressions to the runtime.
export function sdcClockPeriods(text: string, port?: string): number[] {
  return text
    .replace(/\\\r?\n/g, ' ')
    .split(/[\n;]/)
    .flatMap((line) => {
      const command = line.replace(/#.*$/, '').trim()
      if (!/^create_clock\s/.test(command)) return []
      const target = command.match(/\[get_ports\s+([^\]]+)\]/)?.[1]
      if (
        port &&
        (!target || !target.replace(/[{}"]/g, '').trim().split(/\s+/).includes(port))
      )
        return []
      const period = Number(command.match(/(?:^|\s)-period\s+([\d.eE+-]+)(?=\s|$)/)?.[1])
      return Number.isFinite(period) && period > 0 ? [period] : []
    })
}

export function buildPreRunIssues(
  config: PreRunConfiguration,
  label: (en: string, zh: string) => string = (en) => en,
): PreRunIssue[] {
  const issues: PreRunIssue[] = []
  const add = (
    id: string,
    severity: PreRunIssue['severity'],
    targetTab: WorkbenchTab,
    title: string,
    titleZh: string,
    message: string,
    messageZh: string,
  ) => {
    issues.push({
      id,
      severity,
      title: label(title, titleZh),
      message: label(message, messageZh),
      actionLabel: label('Fix', '修复'),
      targetTab,
    })
  }
  if (!config.pdk?.trim() || config.pdkResolved === false)
    add(
      'pdk',
      'error',
      'params',
      'PDK unavailable',
      'PDK 不可用',
      'Select and resolve the workspace PDK.',
      '请选择并解析工作区 PDK。',
    )
  if (!config.topModule?.trim())
    add(
      'top',
      'error',
      'params',
      'Missing top module',
      '缺少顶层模块',
      'Set the RTL top module in the design configuration.',
      '请在设计配置中设置 RTL 顶层模块。',
    )
  if (
    (!config.inputMode || config.inputMode === 'rtl') &&
    !config.rtlFilelist?.trim() &&
    !config.rtlSources?.some((source) => source.trim())
  )
    add(
      'rtl',
      'error',
      'params',
      'Missing RTL inputs',
      '缺少 RTL 输入',
      'Import RTL sources or provide a filelist.',
      '请导入 RTL 源文件或提供文件列表。',
    )
  const expected = 1000 / (config.frequencyMhz ?? 0)
  const periods = sdcClockPeriods(config.sdcText ?? '', config.clock)
  if (
    Number.isFinite(expected) &&
    expected > 0 &&
    periods.some(
      (period) => Math.abs(period - expected) > Math.max(0.001, expected * 0.01),
    )
  ) {
    add(
      'clock',
      'warning',
      'params',
      'Clock period mismatch',
      '时钟周期不匹配',
      `Target frequency implies ${expected.toPrecision(5)} ns. SDC -period specifies ${periods.join(', ')} ns.`,
      `目标频率对应 ${expected.toPrecision(5)} ns，SDC -period 设置为 ${periods.join(', ')} ns。`,
    )
  }
  if (
    ['mixed', 'stale'].includes(config.freshness ?? '') &&
    config.hasExecutedSteps !== false
  )
    add(
      'stale',
      'warning',
      'params',
      'Stale workspace results',
      '工作区结果已过期',
      'Changes to workspace inputs may require rerunning affected steps.',
      '工作区输入已变更，可能需要重跑受影响的步骤。',
    )
  if (config.manualMacroGate && !config.hasConfiguredMacroPlacements)
    add(
      'macros',
      'warning',
      'params',
      'Manual macro placement',
      '手动宏单元布局',
      'The flow pauses after preFloorplan and opens Chip Viewer to save macro positions.',
      '流程将在 preFloorplan 后暂停，并自动打开 Chip Viewer 引导摆放宏单元。',
    )
  const coreUtil =
    typeof config.coreUtil === 'number' && Number.isFinite(config.coreUtil)
      ? config.coreUtil
      : undefined
  const targetDensity =
    typeof config.targetDensity === 'number' && Number.isFinite(config.targetDensity)
      ? config.targetDensity
      : undefined
  if (
    config.dieAreaMode !== 'width_height' &&
    coreUtil !== undefined &&
    coreUtil >= 0.75
  ) {
    const pct = Math.round(coreUtil * 100)
    add(
      'high_utilization',
      'warning',
      'params',
      'High core utilization',
      '核心利用率偏高',
      `Core utilization is set to ${coreUtil} (${pct}%). CTS and timing optimization typically add 15–30% cell area and may exceed the 99% legalization limit. Recommended: 0.45–0.65.`,
      `当前核心利用率为 ${coreUtil}（${pct}%）。CTS 时钟树综合与 Sizer 时序优化通常会额外增加 15%–30% 单元面积，极易超过 99% 上限导致合法化失败，建议调整为 0.45–0.65。`,
    )
  }
  if (
    coreUtil !== undefined &&
    coreUtil > 0 &&
    targetDensity !== undefined &&
    targetDensity > 0 &&
    targetDensity < coreUtil
  ) {
    add(
      'low_target_density',
      'warning',
      'params',
      'Target density below core utilization',
      '布局目标密度低于核心利用率',
      `place.target_density (${targetDensity}) is lower than floorplan.core_util (${coreUtil}); DreamPlace will ignore it and place at the actual utilization.`,
      `布局目标密度 place.target_density（${targetDensity}）低于核心利用率（${coreUtil}），DreamPlace 将忽略该设置并按实际利用率布局。`,
    )
  }
  return issues
}
