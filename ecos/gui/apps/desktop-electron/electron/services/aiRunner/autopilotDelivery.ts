import type {
  AutopilotDeliveryGate,
  AutopilotDeliverySummary,
  AutopilotSessionSnapshot,
} from '@ecos-studio/shared'
import type { EccOutcome } from './eccExecutionAdapter'
import { mergeTuningTargets, evaluateTuningGoal } from '@ecos/ai-core/tuning'

export function delivery(
  a: AutopilotSessionSnapshot,
  result: EccOutcome,
): AutopilotDeliverySummary {
  const { metrics: m, completed, failedStep } = result
  function gate(
    id: AutopilotDeliveryGate['id'],
    label: string,
    match: RegExp,
    observed?: boolean | null,
  ): AutopilotDeliveryGate {
    const status =
      observed === false || (failedStep && match.test(failedStep))
        ? 'fail'
        : (id === 'timing' && a.config.noClock) ||
            (id === 'emir' &&
              result.skippedSteps?.includes('emir') &&
              m.irDropMv == null &&
              result.irDropRatio == null &&
              result.emViolations == null)
          ? 'na'
          : observed === null || !completed.some((step) => match.test(step))
            ? 'warn'
            : 'pass'
    return {
      id,
      label,
      status,
      detail: { pass: '已通过', fail: '未通过', warn: '缺少签核证据', na: '不适用' }[
        status
      ],
    }
  }
  const emir =
    result.emViolations || (result.irDropRatio ?? 0) > 0.05
      ? false
      : m.irDropMv != null
        ? m.irDropMv <= (a.hardTargets?.maxIrDropMv ?? Infinity)
        : a.hardTargets?.maxIrDropMv == null &&
            result.irDropRatio != null &&
            result.emViolations === 0
          ? true
          : null
  const integrity = gate('emir', '电源完整性', /^emir$/, emir)
  if (result.emirTestOnly && integrity.status !== 'fail') {
    integrity.status = 'warn'
    integrity.detail = '合成或探索性 EMIR 数据不能用于签核。'
  }
  const measurements = [integrity.detail]
  if (result.vddDropRatio != null)
    measurements.push('VDD 压降 ' + (result.vddDropRatio * 100).toFixed(2) + '%')
  if (result.vssBounceRatio != null)
    measurements.push('VSS 地弹 ' + (result.vssBounceRatio * 100).toFixed(2) + '%')
  integrity.detail = measurements.join(' · ')
  const gates = [
    gate('syntax', '语法与接口', /^synthesis$/),
    gate('lec', '逻辑等价', /lec/),
    gate(
      'timing',
      '时序',
      /^sta$/,
      a.config.noClock
        ? null
        : m.setupWns === null || m.holdWns === null
          ? null
          : m.setupWns >= 0 && m.holdWns >= 0,
    ),
    gate(
      'drc',
      '设计规则',
      /drc|antenna/,
      result.antennaViolations ? false : m.drcCount === null ? null : m.drcCount === 0,
    ),
    gate('lvs', '版图与网表', /^lvs$/, m.lvsCount === null ? null : m.lvsCount === 0),
    integrity,
  ]
  const signoffGateStatus =
    !result.ok ||
    result.signoff === 'PHYSICAL_FAIL' ||
    result.feasibilityVerdict === 'PHYSICAL_FAIL' ||
    result.feasibilityVerdict === 'TIMING_FAIL' ||
    gates.some((g) => g.status === 'fail')
      ? 'fail'
      : gates.some((g) => g.status === 'warn') || result.signoff !== 'PASS'
        ? 'unknown'
        : 'pass'
  const hard = { ...a.hardTargets, targetFrequencyMhz: a.targetFrequencyMhz }
  const readyForTapeout =
    signoffGateStatus === 'pass' &&
    completed.includes('harden') &&
    (!Object.values(hard).some(Number.isFinite) ||
      evaluateTuningGoal(m, mergeTuningTargets(hard)).satisfied)
  return {
    workspaceId: a.workspaceId,
    readyForTapeout,
    signoffGateStatus,
    gates,
    metrics: {
      frequencyMhz: m.frequencyMaxMhz,
      setupWnsNs: m.setupWns,
      holdWnsNs: m.holdWns,
      dieAreaUm2: m.dieArea,
      cellCount: result.cellCount ?? a.scout?.cellCount ?? null,
      drcCount: m.drcCount,
      tdrcCount: m.tdrcCount,
      stdCellUtilization: m.stdCellUtilization,
      powerMw: m.powerTotalUw == null ? null : m.powerTotalUw / 1000,
      irDropMv: m.irDropMv ?? null,
    },
    layoutPreviewArtifactId: null,
    submissionId: null,
    chipCardSlug: null,
    nextSteps: readyForTapeout
      ? ['复核签核报告和版图。', ...(result.attentionNotes ?? [])]
      : [
          '复核未通过或缺失的签核证据和设计目标。',
          ...(result.closureGap ? [result.closureGap] : []),
        ],
  }
}
