import type { MessageKey } from '@/i18n'
import type { BackendWorkspaceQorComparison } from '@/composables/useBackendWorkspaceQor'
import type {
  DbTrendModel,
  DrcLayerTypeMatrix,
  StaOverviewModel,
} from '@/components/flow-insights/flowInsightsData'
import type { StepDetailsModel } from '@/components/flow-insights/stepDetails'
import { formatQorScore, qorScoreTone } from '@/components/home/qorComparisonData'

export type FlowInsightsModuleId =
  | 'power'
  | 'emir'
  | 'lvs'
  | 'antenna'
  | 'resources'
  | 'db-trends'
  | 'drc'
  | 'timing'
export type FlowKpiTarget = 'qor' | 'checklist' | FlowInsightsModuleId

interface FlowKpiInput {
  qor: BackendWorkspaceQorComparison | null
  checklist: { passed: number; total: number; warning: number; blocked: number }
  sta: StaOverviewModel | null
  drc: DrcLayerTypeMatrix | null
  lvs: StepDetailsModel | null
  trends: DbTrendModel | null
}

export interface FlowKpi {
  id: string
  label: MessageKey
  target: FlowKpiTarget
  value: string
  valueLabel?: MessageKey
  tone: 'green' | 'yellow' | 'orange' | 'red' | 'unrated'
  badge?: MessageKey
}

const finite = (value?: number | null): value is number =>
  value != null && Number.isFinite(value)
const measure = (value: number | null | undefined, digits: number, unit: string) =>
  finite(value) ? `${value.toFixed(digits)} ${unit}` : '—'
const timingTone = (value?: number): FlowKpi['tone'] =>
  finite(value) ? (value < 0 ? 'red' : 'green') : 'unrated'
const areaMetrics = [
  'instance_area',
  'total_cell_area',
  'logic_area',
  'std_cell_area',
  'core_area',
  'die_area',
  'area',
]
const areaUnit = /^(?:[µμu]m(?:²|\^?2))$/i

function findFlowArea(
  trends: FlowKpiInput['trends'],
  qor: FlowKpiInput['qor'],
  metrics: string[],
  accepts: (value: number | null | undefined) => boolean,
) {
  const trendArea = metrics
    .map((id) =>
      trends?.rows
        .find((row) => row.id === id && areaUnit.test(row.unit))
        ?.values.slice()
        .reverse()
        .find(accepts),
    )
    .find(accepts)
  const qorArea = qor?.metrics
    .slice()
    .reverse()
    .find(
      (metric) =>
        metrics.includes(metric.metricName) &&
        areaUnit.test(metric.unit ?? '') &&
        accepts(metric.currentValue),
    )?.currentValue
  return trendArea ?? qorArea
}

export function resolveFlowDieArea(
  trends: FlowKpiInput['trends'],
  qor: FlowKpiInput['qor'],
) {
  return findFlowArea(
    trends,
    qor,
    ['die_area', 'die_area_um2'],
    (value) => finite(value) && value > 0,
  )
}

export function buildFlowKpis({
  qor,
  checklist,
  sta,
  drc,
  lvs,
  trends,
}: FlowKpiInput): FlowKpi[] {
  const setup = sta?.worstSetup?.wns
  const hold = sta?.worstHold?.wns
  const violations = drc?.totalCount
  const mismatches = lvs?.violationCount
  const area = findFlowArea(trends, qor, areaMetrics, finite)
  const hasDrcViolations = finite(violations) && violations > 0
  const hasLvsMismatches = finite(mismatches) && mismatches > 0

  return [
    {
      id: 'qor',
      label: 'flowKpiQor',
      target: 'qor',
      value: formatQorScore(qor?.score),
      valueLabel: qor?.score == null ? 'flowKpiUnrated' : undefined,
      tone: qorScoreTone(qor?.scalarStatus),
    },
    {
      id: 'checklist',
      label: 'flowKpiChecklist',
      target: 'checklist',
      value: `${checklist.passed}/${checklist.total}`,
      tone: checklist.blocked
        ? 'red'
        : checklist.warning
          ? 'yellow'
          : checklist.total && checklist.passed === checklist.total
            ? 'green'
            : 'unrated',
      badge: checklist.blocked
        ? 'flowKpiBlocked'
        : checklist.warning
          ? 'flowKpiWarning'
          : undefined,
    },
    {
      id: 'setup',
      label: 'flowKpiSetup',
      target: 'timing',
      value: `${measure(setup, 3, 'ns')} / ${measure(sta?.frequencyMhz, 1, 'MHz')}`,
      tone: timingTone(setup),
    },
    {
      id: 'hold',
      label: 'flowKpiHold',
      target: 'timing',
      value: measure(hold, 3, 'ns'),
      tone: timingTone(hold),
    },
    {
      id: 'verification',
      label: 'flowKpiVerification',
      target:
        hasLvsMismatches || (!finite(violations) && finite(mismatches)) ? 'lvs' : 'drc',
      value: `${violations ?? '—'} / ${mismatches ?? '—'}`,
      tone: hasLvsMismatches
        ? 'red'
        : hasDrcViolations
          ? 'yellow'
          : violations === 0 && mismatches === 0
            ? 'green'
            : 'unrated',
    },
    {
      id: 'area',
      label: 'flowKpiArea',
      target: 'db-trends',
      value: measure(area, 1, 'µm²'),
      tone: 'unrated',
    },
  ]
}
