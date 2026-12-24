import { computed, type Ref } from 'vue'
import {
  type EngineeringTimingEnrichment,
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
import { isDrvCheck, signoffState } from './signoffChecks'
import { drvTone } from './analysis/timingModel'
import { stepToken } from './workspaceJourney'
import { useWorkbenchI18n } from './workbenchV2I18n'
import type { TelemetryItem } from './WorkspaceWorkbenchHeader.vue'
import type { AnalysisTab } from './workbenchNavigation'

export function useWorkbenchOverview(
  overview: Readonly<Ref<WorkspaceOverviewCore | null | undefined>>,
  timingReport: Readonly<Ref<EngineeringTimingEnrichment | undefined>>,
) {
  const { label } = useWorkbenchI18n()
  const configuration = computed(() => sectionData(overview.value?.configuration))
  const findings = computed(() => sectionData(overview.value?.checklist)?.findings ?? [])
  const { state: qor } = useBackendWorkspaceQor()
  const comparison = computed(() => qor.value.comparison)
  const { sta, drc, drcRelated, dbTrends } = useFlowInsights()
  const flowInsights = computed(() => sectionData(overview.value?.flowInsights))
  const routeLaTotalOverflow = computed(() => {
    const stale = overview.value?.resultFreshness?.staleStepIds ?? []
    if (stale.some((id) => ['route', 'routing', 'drc'].includes(stepToken(id))))
      return null
    const steps = sectionData(overview.value?.flow)?.steps ?? []
    const completed = steps
      .filter((step) => ['succeeded', 'warning'].includes(step.state))
      .map((step) => stepToken(step.stepId))
    return completed.includes('drc') &&
      (completed.includes('route') || completed.includes('routing'))
      ? (drcRelated.value?.routeLaOverflow ?? null)
      : null
  })
  const fixedOutline = computed(
    () =>
      !!(
        configuration.value?.fixedOutline ||
        configuration.value?.mpcConstraints ||
        configuration.value?.mpcDisplayName
      ),
  )
  const { summary: power } = usePowerSummary()
  const { summary: lvs } = useLvsSummary()
  const { summary: antenna } = useAntennaSummary()
  const totalPowerUw = computed(() => {
    const summary = power.value
    return summary && summary.internalUw + summary.switchingUw + summary.leakageUw
  })
  const specMetrics = computed(() => {
    const frequency = configuration.value?.frequencyMaxMhz
    const setup = sta.value?.worstSetup?.wns
    const period =
      frequency && frequency > 0 && setup != null ? 1000 / frequency - setup : null
    return {
      frequencyMhz: period !== null && period > 0 ? 1000 / period : undefined,
      setupWnsNs: setup,
      holdWnsNs: sta.value?.worstHold?.wns,
      dieAreaUm2:
        positiveDieArea(configuration.value?.dieArea) ??
        resolveFlowDieArea(dbTrends.value, comparison.value) ??
        null,
      drcCount: drc.value?.totalCount,
      routeLaTotalOverflow: routeLaTotalOverflow.value,
      fixedOutline: fixedOutline.value,
      powerMw: totalPowerUw.value == null ? undefined : totalPowerUw.value / 1000,
    }
  })
  const recipeMetrics = computed(() => ({
    setupWns: sta.value?.worstSetup?.wns,
    holdWns: sta.value?.worstHold?.wns,
    drcCount: drc.value?.totalCount,
    routeLaTotalOverflow: routeLaTotalOverflow.value,
    fixedOutline: fixedOutline.value,
    overflow:
      drcRelated.value?.routeLaOverflow ??
      flowInsights.value?.congestion.find(({ mapKind }) => mapKind === 'egr')?.total,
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
      value: totalPowerUw.value == null ? '—' : `${totalPowerUw.value.toPrecision(4)} µW`,
      tone: 'unrated',
      delta: metricDelta(/(?:^|_)(?:total_power|power_total|total_uw)(?:_uw)?$/i),
    })
    return items
  })
  const gates = computed(() => {
    const steps = sectionData(overview.value?.flow)?.steps ?? []
    const rows: { tab: AnalysisTab; caption: string; state: string }[] = []
    function gate(
      tab: AnalysisTab,
      caption: string,
      pattern: RegExp,
      measured?: 'pass' | 'failed' | 'warning' | null,
      optional = false,
    ) {
      const matching = steps.filter(({ stepId }) => pattern.test(stepToken(stepId)))
      const checks = findings.value.filter((finding) => {
        if (isDrvCheck(finding)) return pattern.test('drv')
        return (
          pattern.test(stepToken(finding.step)) ||
          pattern.test(stepToken(finding.category))
        )
      })
      const states = checks.map(({ state, blocked }) => signoffState(state, blocked))
      for (const step of matching) {
        if (step.state === 'failed' || step.state === 'blocked') states.push('failed')
        else if (step.state === 'warning') states.push('warning')
        else if (step.checklistStatus) states.push(signoffState(step.checklistStatus))
      }
      if (measured) states.push(measured)
      if (optional && !states.length && !matching.length) return
      const state = states.includes('failed')
        ? 'failed'
        : states.includes('warning')
          ? 'warning'
          : states.includes('pass') && !states.includes('unavailable')
            ? 'pass'
            : '—'
      rows.push({ tab, caption, state })
    }
    function countState(count?: number | null) {
      return count == null ? null : count > 0 ? 'failed' : 'pass'
    }
    const setup = sta.value?.worstSetup?.wns
    const hold = sta.value?.worstHold?.wns
    const timing =
      (setup ?? 0) < 0 || (hold ?? 0) < 0
        ? 'failed'
        : setup != null && hold != null
          ? 'pass'
          : null
    const drv = timingReport.value?.drv
    const drvStates = {
      bad: 'failed',
      warn: 'warning',
      good: 'pass',
      neutral: null,
    } as const
    gate('timing', label('Timing', '时序'), /^(sta|timing)$/, timing)
    gate('timing', 'DRV', /drv/, drv ? drvStates[drvTone(drv)] : null, true)
    gate('verification', 'DRC', /^drc$/, countState(drc.value?.totalCount))
    gate('verification', 'LVS', /^lvs$/, countState(lvs.value?.violationCount))
    gate(
      'verification',
      label('Antenna', '天线效应'),
      /^antenna(check)?$/,
      countState(antenna.value?.violationCount),
    )
    gate('verification', 'LEC', /^(postroute)?lec$/, null, true)
    gate('power', label('Power', '功耗'), /^power(analysis)?$/, null, true)
    gate('power', 'EMIR', /^emir$/)
    return rows
  })

  return { comparison, telemetry, recipeMetrics, specMetrics, gates }
}

export function sectionData<T>(section: ReadSection<T> | undefined): T | undefined {
  return section && (section.status === 'ready' || section.status === 'partial')
    ? section.data
    : undefined
}
