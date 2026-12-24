import type {
  EngineeringPhysicalRouting,
  EngineeringPowerIntegrity,
  EngineeringVerificationSummary,
} from '@ecos-studio/shared'
import { isMacroGds, missingMacroGds, isDrvCheck, signoffState } from '../signoffChecks'
import type { Locale } from '@/i18n'
import { formatGateTitle } from '@/views/project-management/diagnosisFormat'
import { analysisForStep } from '../workbenchNavigation'
import { translate, analysisLabel, type AnalysisKey } from './analysisI18n'
import type { AnalysisTone, OverviewProps, RedesignedAnalysisTab } from './analysisTypes'
import { mhz, num, pct, ratio } from './analysisFormat'
import {
  allSetupCornersClosed,
  drvTone,
  drvCounts,
  modes,
  slackTone,
  worst,
  slackText,
} from './timingModel'

export interface ClosureBlocker {
  id: string
  severity: 'blocked' | 'fail' | 'warn'
  domainTab: RedesignedAnalysisTab
  title: string
  detail: string
  paramStep?: string
  layoutStep?: string
}

export function buildPhysicalInsights(
  physical?: EngineeringPhysicalRouting,
  locale: Locale = 'en',
) {
  const rows: ClosureBlocker[] = []
  if (!physical?.available) return rows
  function add(id: string, title: string, detail: string, paramStep = 'routing') {
    rows.push({
      id,
      title,
      detail,
      paramStep,
      severity: 'warn',
      domainTab: 'physical',
      layoutStep: physical?.sourceStepId ?? 'routing',
    })
  }
  const peak = [...physical.congestionByStep].sort(
    (a, b) => (b.vhRatio ?? 0) - (a.vhRatio ?? 0),
  )[0]
  if (peak?.vhRatio != null && peak.vhRatio >= 1.8)
    add(
      'overflow',
      translate(locale, 'imbalance'),
      analysisLabel(locale, peak.stepId) + ' · ' + ratio(peak.vhRatio),
      'placement',
    )
  const layers = [...physical.routingLayers].sort((a, b) => a.layerOrder - b.layerOrder)
  const lower =
    layers[0]?.wireRatioPct != null && layers[1]?.wireRatioPct != null
      ? layers[0].wireRatioPct + layers[1].wireRatioPct
      : null
  const idle = layers.slice(2).filter((l) => l.wireLenUm === 0 && l.wireRatioPct === 0)
  if (lower !== null && lower >= 70 && idle.length)
    add(
      'metal',
      translate(locale, 'concentrated', pct(lower)),
      translate(locale, 'unused') + ' · ' + idle.map((l) => l.layerName).join(', '),
    )
  const detour = physical.wirelength.detourRatio
  if (detour != null && detour >= 1.35)
    add(
      'detour',
      translate(locale, 'detour'),
      translate(locale, 'routed') + ' / HPWL · ' + ratio(detour),
    )
  return rows
}
export function buildPowerInsights(
  power?: EngineeringPowerIntegrity,
  locale: Locale = 'en',
) {
  const rows: ClosureBlocker[] = []
  if (!power) return rows
  const { power: p, emir: e } = power
  function add(
    id: string,
    title: AnalysisKey,
    detail: string,
    severity: ClosureBlocker['severity'] = 'warn',
    layoutStep = 'emir',
  ) {
    rows.push({
      id,
      title: translate(locale, title),
      detail,
      severity,
      domainTab: 'power',
      layoutStep,
    })
  }
  const clock = p.groups.find((g) => g.group.toLowerCase() === 'clock_network')
  if (p.available && clock && clock.percent >= 35)
    add('clock', 'clockShare', pct(clock.percent), 'warn', 'power_analysis')
  if (e.available) {
    if (e.technologyIsSynthetic)
      add('synthetic', 'synthetic', translate(locale, 'syntheticDetail'))
    if (
      e.exploratory ||
      e.supplyCoverage?.allowUnmappedPgPins ||
      (e.supplyCoverage?.coveragePercent ?? 100) < 100 ||
      e.supplyCoverage?.suppliesWithoutBothContacts
    )
      add(
        'exploratory',
        'exploratory',
        translate(
          locale,
          e.supplyCoverage?.allowUnmappedPgPins ? 'unmapped' : 'emirRisk',
        ),
      )
    const violations = e.emViolationCount ?? e.emSummary?.violations
    if (violations && violations > 0) add('em', 'emViolations', num(violations), 'fail')
  }
  return rows
}
export function gateCounts(v: EngineeringVerificationSummary) {
  return {
    drc: v.drc.available ? v.drc.totalViolations : null,
    lvs: v.lvs.available ? v.lvs.violationCount : null,
    antenna: v.antenna.available ? v.antenna.violationCount : null,
  }
}
export function gateTones(v: EngineeringVerificationSummary) {
  const counts = gateCounts(v)
  function tone(key: keyof typeof counts): AnalysisTone {
    const count = counts[key]
    if (count == null) return 'neutral'
    if (count > 0 || /^(failed|failure|error|blocked)$/i.test(v[key].runState ?? ''))
      return 'bad'
    if (
      /^(running|skipped|cancelled|incomplete|not-started)$/i.test(v[key].runState ?? '')
    )
      return 'neutral'
    if (
      key === 'antenna' &&
      ((v.antenna.pinsMissingAntennaInfo ?? 0) > 0 ||
        (v.antenna.skippedSegments ?? 0) > 0)
    )
      return 'warn'
    return 'good'
  }
  const lec: AnalysisTone =
    !v.lec.available || v.lec.status === 'not-run'
      ? 'neutral'
      : v.lec.status === 'proven'
        ? 'good'
        : 'bad'
  return { drc: tone('drc'), lvs: tone('lvs'), antenna: tone('antenna'), lec }
}
export function buildClosureBlockers(
  snapshot: OverviewProps['snapshot'],
  comparison: OverviewProps['comparison'],
  specMetrics: OverviewProps['specMetrics'],
  findings: OverviewProps['findings'],
  locale: Locale = 'en',
) {
  const rows: ClosureBlocker[] = []
  const t = (key: AnalysisKey) => translate(locale, key)
  const timing = snapshot?.timing
  for (const mode of modes) {
    const worstCorner = timing?.available ? worst(timing, mode) : undefined
    const corner =
      timing?.available && slackTone(worstCorner?.[mode]) !== 'bad'
        ? (timing.corners.find((c) => slackTone(c[mode]) === 'bad') ?? worstCorner)
        : worstCorner
    const slack = corner?.[mode]
    const fallback = mode === 'setup' ? specMetrics?.setupWnsNs : specMetrics?.holdWnsNs
    if (slackTone(slack) === 'bad' || (slack?.wnsNs == null && (fallback ?? 0) < 0)) {
      rows.push({
        id: mode,
        severity: 'fail',
        domainTab: 'timing',
        title: 'STA · ' + t(mode),
        detail:
          corner && slack && slackTone(slack) === 'bad'
            ? corner.corner + ' · WNS / TNS (ns) / NVP · ' + slackText(slack)
            : 'WNS · ' + num(fallback, 4) + ' ns',
        paramStep: 'timingOptimization',
        layoutStep: 'sta',
      })
    }
  }
  if (timing?.available) {
    const tone = drvTone(timing.drv)
    if (tone === 'bad' || tone === 'warn')
      rows.push({
        id: 'drv',
        severity: 'warn',
        domainTab: 'timing',
        title: t('drv'),
        detail:
          t('counts') +
          ' · ' +
          drvCounts(timing.drv)
            .map((n) => num(n))
            .join(' / '),
        paramStep: 'timingOptimization',
        layoutStep: 'sta',
      })
    const actual = timing.minimumFrequencyMhz ?? specMetrics?.frequencyMhz
    const target = timing.targetFrequencyMhz
    const setupClosed = allSetupCornersClosed(timing)
    if (actual != null && target != null && actual < target)
      rows.push({
        id: 'frequency',
        severity: setupClosed ? 'warn' : 'fail',
        domainTab: 'timing',
        title: t('frequency'),
        detail:
          mhz(actual) +
          ' < ' +
          mhz(target) +
          (setupClosed ? ' · ' + t('fmaxEstimate') : ''),
        paramStep: 'timingOptimization',
        layoutStep: 'sta',
      })
    if (timing.missingCorners.length)
      rows.push({
        id: 'missing',
        severity: 'warn',
        domainTab: 'timing',
        title: t('staView'),
        detail: translate(locale, 'missing', timing.missingCorners.join(', ')),
        layoutStep: 'sta',
      })
  }
  if (timing?.cts.available && (timing.cts.targetUnmetCount ?? 0) > 0)
    rows.push({
      id: 'cts',
      severity: 'warn',
      domainTab: 'timing',
      title: t('skewMiss'),
      detail: [
        t('softTarget'),
        num(timing.cts.targetUnmetCount),
        timing.cts.worstSkewNs == null ? '' : num(timing.cts.worstSkewNs, 4) + ' ns',
      ]
        .filter(Boolean)
        .join(' · '),
      paramStep: 'cts',
      layoutStep: 'cts',
    })
  const v = snapshot?.verification
  if (v) {
    const counts = gateCounts(v)
    const tones = gateTones(v)
    for (const key of ['drc', 'lvs', 'antenna'] as const) {
      if (tones[key] === 'bad')
        rows.push({
          id: key,
          severity: 'fail',
          domainTab: 'verification',
          title: t(key),
          detail: counts[key] ? t('violations') + ' · ' + num(counts[key]) : t('fail'),
          layoutStep: key === 'antenna' ? 'antenna_check' : key,
        })
    }
    if (tones.antenna === 'warn')
      rows.push({
        id: 'antennaCoverage',
        severity: 'warn',
        domainTab: 'verification',
        title: t('antenna'),
        detail:
          t('missingPins') +
          ' · ' +
          num(v.antenna.pinsMissingAntennaInfo) +
          ' / ' +
          t('skipped') +
          ' · ' +
          num(v.antenna.skippedSegments),
        layoutStep: 'antenna_check',
      })
    if (tones.lec === 'bad')
      rows.push({
        id: 'lec',
        severity: 'fail',
        domainTab: 'verification',
        title: t('postroutelec'),
        detail: t(v.lec.status),
        layoutStep: 'routing',
      })
  }
  if (!v?.drc.available && (specMetrics?.drcCount ?? 0) > 0)
    rows.push({
      id: 'drc',
      severity: 'fail',
      domainTab: 'verification',
      title: t('drc'),
      detail: t('violations') + ' · ' + num(specMetrics?.drcCount),
      layoutStep: 'drc',
    })
  rows.push(
    ...buildPhysicalInsights(snapshot?.physical, locale),
    ...buildPowerInsights(snapshot?.power, locale),
  )
  const ext = comparison?.qorSnapshotExtension
  const macroDetails = [
    ...missingMacroGds(findings).map((f) => f.summary || f.title),
    ...(ext?.diagnoses ?? [])
      .filter(
        (d) =>
          (isMacroGds(d.diagnosisId) || isMacroGds(d.rootCauseCode ?? '')) &&
          !/^(resolved|inactive|pass|passed)$/i.test(d.state),
      )
      .flatMap((d) =>
        d.triggerFeatures.length
          ? d.triggerFeatures
          : [ext?.feasibility.closureGap || d.diagnosisId],
      ),
    ...(ext?.feasibility.gates ?? [])
      .filter((g) => isMacroGds(g.id) && g.state === 'failed')
      .map((g) => g.metrics.join(', ') || ext?.feasibility.closureGap || g.stage),
  ]
  if (macroDetails.length)
    rows.push({
      id: 'macro-gds',
      severity: 'blocked',
      domainTab: 'physical',
      title: t('macroGds'),
      detail: [...new Set(macroDetails)].join(' · '),
      layoutStep: 'filler',
    })
  for (const finding of findings) {
    if (isMacroGds(finding.id)) continue
    const state = signoffState(finding.state, finding.blocked)
    if (state !== 'failed' && state !== 'warning') continue
    // A single electrical check can also appear as measured STA violations.
    const isDrv = isDrvCheck(finding)
    if (isDrv) {
      const drv = rows.find((row) => row.id === 'drv')
      if (drv) {
        if (finding.blocked) drv.severity = 'blocked'
        continue
      }
    }
    rows.push({
      id: 'finding-' + finding.id,
      severity: (isDrv ? finding.blocked : state === 'failed') ? 'blocked' : 'warn',
      title: finding.title,
      detail: finding.summary,
      domainTab: analysisForStep(finding.step),
    })
  }
  const earlyWarning = ext?.preRouteEarlyWarning
  if (earlyWarning?.triggered) {
    rows.push({
      id: 'early-warning',
      severity: 'warn',
      domainTab: 'physical',
      title: t('earlyWarning') + ' · ' + earlyWarning.severity,
      detail: earlyWarning.reasons.join(' · '),
      layoutStep: 'placement',
    })
  }
  const feasibility = ext?.feasibility
  for (const gate of feasibility?.gates ?? []) {
    if (gate.state !== 'failed' || isMacroGds(gate.id)) continue
    if (
      ['GATE_MAX_TRANSITION', 'GATE_MAX_CAPACITANCE', 'GATE_MAX_FANOUT'].includes(gate.id)
    ) {
      const drv = rows.find((row) => row.id === 'drv')
      if (drv) {
        if (gate.blocksTapeout) drv.severity = 'blocked'
        continue
      }
    }
    if (
      !rows.some((row) => row.id === 'gate-' + gate.id) &&
      !(gate.id === 'GATE_LEC' && rows.some((row) => row.id === 'lec'))
    )
      rows.push({
        id: 'gate-' + gate.id,
        severity: gate.blocksTapeout ? 'blocked' : 'warn',
        domainTab: analysisForStep(gate.stage),
        title: t('gate') + ' · ' + formatGateTitle(gate.id),
        detail: gate.metrics.join(', ') || gate.stage,
      })
  }
  const timingVerdictOnly =
    feasibility?.verdict === 'TIMING_FAIL' || feasibility?.failureDomain === 'timing_only'
  if (
    (feasibility?.status === 'PHYSICAL_FAIL' ||
      feasibility?.verdict === 'TIMING_FAIL' ||
      comparison?.scalarStatus === 'FAIL') &&
    !rows.some((row) => row.severity !== 'warn')
  )
    rows.push({
      id: 'gate',
      severity: 'blocked',
      domainTab: timingVerdictOnly ? 'timing' : 'verification',
      title: timingVerdictOnly ? t('timingFail') : t('gate'),
      detail: feasibility?.closureGap || t('fail'),
    })
  const priority = { blocked: 0, fail: 1, warn: 2 }
  return rows.sort((a, b) => priority[a.severity] - priority[b.severity])
}

export function computeAnalysisTabTones(
  snapshot: OverviewProps['snapshot'],
  comparison: OverviewProps['comparison'],
  findings: OverviewProps['findings'],
): Record<RedesignedAnalysisTab, AnalysisTone> {
  const v = snapshot?.verification
  const tones: Record<RedesignedAnalysisTab, AnalysisTone> = {
    overview:
      comparison?.qorSnapshotExtension?.feasibility.status === 'PASS'
        ? 'good'
        : 'neutral',
    timing:
      snapshot?.timing?.available &&
      snapshot.timing.corners.some((c) => c.setup.wnsNs != null && c.hold.wnsNs != null)
        ? 'good'
        : 'neutral',
    physical: snapshot?.physical?.available ? 'good' : 'neutral',
    verification:
      v && Object.values(gateTones(v)).every((t) => t === 'good') ? 'good' : 'neutral',
    power: snapshot?.power?.power.available ? 'good' : 'neutral',
    convergence: 'neutral',
    quality: 'neutral',
  }
  for (const row of buildClosureBlockers(snapshot, comparison, null, findings)) {
    for (const tab of [row.domainTab, 'overview'] as const)
      if (tones[tab] !== 'bad') tones[tab] = row.severity === 'warn' ? 'warn' : 'bad'
  }
  return tones
}
