import { computed, type Ref } from 'vue'
import {
  checklistDisplayState,
  type ReadSection,
  type WorkspaceOverviewCore,
} from '@ecos-studio/shared'
import { useBackendWorkspaceQor } from '@/composables/useBackendWorkspaceQor'
import { useFlowInsights } from '@/composables/useFlowInsights'
import { usePowerSummary } from '@/composables/usePowerSummary'
import { useLvsSummary, useAntennaSummary } from '@/composables/useStepDetails'
import {
  buildFlowKpis,
  resolveFlowDieArea,
} from '@/components/workspace-dashboard/flowKpiData'
import { checklistStatusSummary } from '@/components/home/dashboardData'
import { positiveDieArea } from '@/components/project-hub/specContract'
import { buildPowerBreakdown } from './engineeringAnalysisModels'
import { useWorkbenchI18n } from './workbenchV2I18n'
import type { TelemetryItem } from './WorkspaceWorkbenchHeader.vue'
import type { AnalysisTab } from './workbenchNavigation'

export function useWorkbenchOverview(
  overview: Readonly<Ref<WorkspaceOverviewCore | null | undefined>>,
) {
  const { label } = useWorkbenchI18n()
  const configuration = computed(() => sectionData(overview.value?.configuration))
  const findings = computed(() => sectionData(overview.value?.checklist)?.findings ?? [])
  const { state: qor } = useBackendWorkspaceQor()
  const comparison = computed(() => qor.value.comparison)
  const { sta, drc, drcRelated, dbTrends } = useFlowInsights()
  const flowInsights = computed(() => sectionData(overview.value?.flowInsights))
  const { summary: power } = usePowerSummary()
  const { summary: lvs } = useLvsSummary()
  const { summary: antenna } = useAntennaSummary()
  const specMetrics = computed(() => {
    const frequency = configuration.value?.frequencyMaxMhz
    const setup = sta.value?.worstSetup?.wns
    const period =
      frequency && frequency > 0 && setup != null ? 1000 / frequency - setup : null
    const powerUw = buildPowerBreakdown(power.value)?.totalUw
    return {
      frequencyMhz: period !== null && period > 0 ? 1000 / period : undefined,
      setupWnsNs: setup,
      holdWnsNs: sta.value?.worstHold?.wns,
      dieAreaUm2:
        positiveDieArea(configuration.value?.dieArea) ??
        resolveFlowDieArea(dbTrends.value, comparison.value) ??
        null,
      drcCount: drc.value?.totalCount,
      powerMw: powerUw === undefined ? undefined : powerUw / 1000,
    }
  })
  const recipeMetrics = computed(() => ({
    setupWns: sta.value?.worstSetup?.wns,
    drcCount: drc.value?.totalCount,
    overflow:
      drcRelated.value?.routeLaOverflow ??
      flowInsights.value?.congestion.find(({ mapKind }) => mapKind === 'egr')
        ?.hotspotCount,
    utilization: configuration.value?.coreUtilization,
    dieArea: configuration.value?.dieArea,
    maxDieArea: configuration.value?.mpcConstraints?.maximumArea,
  }))
  function metricDelta(ids: RegExp) {
    const metric = comparison.value?.metrics
      .slice()
      .reverse()
      .find(
        (item) =>
          ids.test(item.metricName) && item.absoluteDelta != null && item.isDirectional,
      )
    return metric?.absoluteDelta != null
      ? { value: metric.absoluteDelta, state: metric.state }
      : undefined
  }
  const telemetry = computed<TelemetryItem[]>(() => {
    const qor = comparison.value
    const scoreDelta =
      qor?.score != null && qor.baselineScore != null
        ? qor.score - qor.baselineScore
        : null
    const powerUw = buildPowerBreakdown(power.value)?.totalUw
    const utilization = recipeMetrics.value.utilization
    const kpis = buildFlowKpis({
      qor,
      sta: sta.value,
      drc: drc.value,
      checklist: checklistStatusSummary(findings.value),
      lvs: lvs.value,
      trends: dbTrends.value,
    })
    const ids: Record<string, RegExp | undefined> = {
      setup: /(?:^|_)setup_wns(?:_ns)?$|^wns$/i,
      hold: /(?:^|_)hold_wns(?:_ns)?$/i,
      area: /(?:^|_)die_area(?:_um2)?$/i,
      verification: /(?:^|_)drc_count$/i,
    }
    const items: TelemetryItem[] = kpis.map((item) => ({
      ...item,
      ...(item.id === 'area'
        ? {
            label: null,
            caption: label('Die Area / Util', '芯片面积 / 利用率'),
            value: `${specMetrics.value.dieAreaUm2 != null ? specMetrics.value.dieAreaUm2.toFixed(1) + ' µm²' : '—'} / ${utilization != null ? (100 * utilization).toFixed(1) + '%' : '—'}`,
          }
        : {}),
      ...(item.id === 'verification'
        ? { label: null, caption: 'DRC', value: String(drc.value?.totalCount ?? '—') }
        : {}),
      delta:
        item.id === 'qor' && scoreDelta !== null
          ? {
              value: scoreDelta,
              state:
                scoreDelta > 0
                  ? 'improvement'
                  : scoreDelta < 0
                    ? 'regression'
                    : 'neutral',
            }
          : ids[item.id]
            ? metricDelta(ids[item.id]!)
            : undefined,
    }))
    items.push({
      id: 'power',
      label: null,
      caption: label('Total Power', '总功耗'),
      target: 'power',
      value: powerUw == null ? '—' : `${powerUw.toPrecision(4)} µW`,
      tone: 'unrated',
      delta: metricDelta(/(?:^|_)(?:total_power|power_total|total_uw)(?:_uw)?$/i),
    })
    return items
  })
  const verificationState = (count?: number | null) =>
    count == null ? '—' : count > 0 ? 'failed' : 'pass'
  const checklistStates = computed(() =>
    findings.value.map(({ state, blocked }) => checklistDisplayState(state, blocked)),
  )
  const gates = computed<{ tab: AnalysisTab; caption?: string; state: string }[]>(() => [
    {
      tab: 'timing',
      state:
        sta.value?.worstSetup != null && sta.value?.worstHold != null
          ? verificationState(
              Number(sta.value.worstSetup.wns < 0 || sta.value.worstHold.wns < 0),
            )
          : '—',
    },
    { tab: 'drc', caption: 'DRC', state: verificationState(drc.value?.totalCount) },
    { tab: 'drc', caption: 'LVS', state: verificationState(lvs.value?.violationCount) },
    {
      tab: 'drc',
      caption: label('Antenna', '天线效应'),
      state: verificationState(antenna.value?.violationCount),
    },
    {
      tab: 'checklist',
      state: checklistStates.value.includes('failed')
        ? 'failed'
        : checklistStates.value.includes('warning')
          ? 'warning'
          : checklistStates.value.length &&
              checklistStates.value.every((state) => state === 'pass')
            ? 'pass'
            : '—',
    },
  ])

  return { comparison, flowInsights, telemetry, recipeMetrics, specMetrics, gates }
}

export function sectionData<T>(section: ReadSection<T> | undefined): T | undefined {
  return section && (section.status === 'ready' || section.status === 'partial')
    ? section.data
    : undefined
}
