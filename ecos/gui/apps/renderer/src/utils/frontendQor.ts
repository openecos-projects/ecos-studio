import { formatLocale } from '@/i18n/messages'
import { isAbsoluteLocalPath, normalizeLocalPath } from '@ecos-studio/shared'

export type FrontendQorStatus = 'pass' | 'blocked' | 'incomplete' | 'unavailable'

export interface FrontendQorMetric {
  id: string
  label: string
  value: number
  display: string
  unit: string
  category: string
  direction: string
  gate: boolean
  trend: boolean
}

export interface FrontendQorGate {
  id: string
  label: string
  state: 'pass' | 'failed' | 'incomplete' | 'unavailable'
  actual: number | string | null
  operator: string
  expected: number | string | null
}

export interface FrontendQorHotspot {
  id: string
  label: string
  severity: 'critical' | 'warning' | 'info'
  description: string
  source: string
}

export interface FrontendQorScoreComponent {
  id: string
  label: string
  earned: number
  possible: number
  summary: string
}

export interface FrontendQorScore {
  label: string
  value: number
  maximum: number
  scoringVersion: number
  components: FrontendQorScoreComponent[]
}

export interface FrontendSourceLocation {
  file: string
  line: number
}

export interface FrontendReviewFinding extends FrontendSourceLocation {
  severity: 'error' | 'warning' | 'info'
  code: string
  message: string
}

export interface FrontendSimCase {
  name: string
  status: 'passed' | 'failed'
  durationMs?: number
}

export interface FrontendCoverage {
  coverageScore: number | null
  lineCoveragePct: number | null
  branchCoveragePct: number | null
}

export interface FrontendHandoffClock {
  clockPort: string | null
  clockPortSource: 'declared' | 'inferred' | 'none' | null
  noClock: boolean
}

export interface FrontendStepQorAnalysis extends FrontendCoverage, FrontendHandoffClock {
  status: FrontendQorStatus
  analysisStatus: string
  available: boolean
  comparisonFingerprint: string
  inputFingerprint: string
  score: FrontendQorScore | null
  metrics: FrontendQorMetric[]
  gates: FrontendQorGate[]
  hotspots: FrontendQorHotspot[]
  simCases: FrontendSimCase[]
  findings: FrontendReviewFinding[]
}

export interface FrontendStepQorArtifacts {
  metrics?: unknown
  summary?: unknown
  hotspots?: unknown
}

interface FrontendStepReports {
  coverage?: unknown
  cases?: unknown
  review?: unknown
  handoff?: unknown
}

const emptyDiagnostics = {
  coverageScore: null,
  lineCoveragePct: null,
  branchCoveragePct: null,
  clockPort: null,
  clockPortSource: null,
  noClock: false,
  simCases: [],
  findings: [],
} satisfies Pick<
  FrontendStepQorAnalysis,
  keyof FrontendCoverage | keyof FrontendHandoffClock | 'simCases' | 'findings'
>

type JsonRecord = Record<string, unknown>
const CURRENT_QOR_STEP_STATES = new Set([
  'success',
  'reused',
  'failed',
  'incomplete',
  'imcomplete',
])
const COUNT_GATE_EVIDENCE: Record<
  string,
  { singular: string; plural: string; requirement: string }
> = {
  frontend_contracts: {
    singular: 'input contract failure',
    plural: 'input contract failures',
    requirement: 'none allowed',
  },
  no_actionable_errors: {
    singular: 'actionable RTL error',
    plural: 'actionable RTL errors',
    requirement: 'none allowed',
  },
  no_elaboration_errors: {
    singular: 'elaboration error',
    plural: 'elaboration errors',
    requirement: 'none allowed',
  },
  all_modules_resolved: {
    singular: 'unresolved module',
    plural: 'unresolved modules',
    requirement: 'none allowed',
  },
  no_cpu_lint_errors: {
    singular: 'CPU-owned lint error',
    plural: 'CPU-owned lint errors',
    requirement: 'none allowed',
  },
  all_required_cases_pass: {
    singular: 'required simulation failure',
    plural: 'required simulation failures',
    requirement: 'none allowed',
  },
  difftest_matches_reference: {
    singular: 'Difftest mismatch',
    plural: 'Difftest mismatches',
    requirement: 'none allowed',
  },
}

export interface FrontendQorStepStateOptions {
  running?: boolean
  stale?: boolean
}

export function parseFrontendStepQorTexts(
  metricsText: string | null | undefined,
  summaryText: string | null | undefined,
  hotspotsText: string | null | undefined,
): FrontendStepQorAnalysis {
  return parseFrontendStepQorArtifacts({
    metrics: parseRecord(metricsText),
    summary: parseRecord(summaryText),
    hotspots: parseRecord(hotspotsText),
  })
}

export function parseFrontendStepQorArtifacts(
  artifacts: FrontendStepQorArtifacts | null | undefined,
  reports?: FrontendStepReports | null,
  projectPath?: string,
): FrontendStepQorAnalysis {
  const metricsRecord = recordValue(artifacts?.metrics)
  const summaryRecord = recordValue(artifacts?.summary)
  const hotspotsRecord = recordValue(artifacts?.hotspots)
  const metricsValid =
    metricsRecord?.schema_version === 3 && Array.isArray(metricsRecord.metrics)
  const summaryValid =
    summaryRecord?.schema_version === 4 && Array.isArray(summaryRecord.gates)
  const hotspotsValid =
    hotspotsRecord?.schema_version === 3 && Array.isArray(hotspotsRecord.hotspots)
  const artifactPresent = metricsValid || summaryValid || hotspotsValid
  const generations = [metricsRecord, summaryRecord, hotspotsRecord].map((record) =>
    stringValue(record?.generation),
  )
  const generationValid =
    generations.every(Boolean) && generations.every((value) => value === generations[0])
  const artifactAvailable =
    metricsValid && summaryValid && hotspotsValid && generationValid
  const rawStatus = stringValue(summaryRecord?.quality_status)
  const status: FrontendQorStatus =
    artifactAvailable && isFrontendQorStatus(rawStatus)
      ? rawStatus
      : artifactPresent
        ? 'incomplete'
        : 'unavailable'
  const comparison = artifactAvailable
    ? recordValue(recordValue(summaryRecord?.context)?.comparison)
    : null
  const rawInputFingerprint = recordValue(comparison?.inputs)?.input_fingerprint
  const inputFingerprint =
    typeof rawInputFingerprint === 'string' && /^[a-f0-9]{64}$/i.test(rawInputFingerprint)
      ? rawInputFingerprint
      : ''

  return {
    ...parseCoverage(
      artifactAvailable ? metricsRecord?.metrics : undefined,
      artifactAvailable ? summaryRecord?.score : undefined,
      reports?.coverage,
    ),
    ...parseFrontendHandoffClock(reports?.handoff),
    simCases: arrayValue(reports?.cases).flatMap((value) => {
      const testCase = recordValue(value)
      const name = stringValue(testCase?.name)
      const status = testCase?.status
      const passed = status === 'passed' || status === 'pass' || testCase?.ok === true
      const failed = status === 'failed' || status === 'fail' || testCase?.ok === false
      if (!name || (!passed && !failed)) return []
      const durationMs = numberValue(testCase?.duration_ms)
      return [
        {
          name,
          status: failed ? 'failed' : 'passed',
          ...(durationMs !== null && durationMs >= 0 ? { durationMs } : {}),
        },
      ]
    }),
    findings: arrayValue(recordValue(reports?.review)?.issues).flatMap((value) => {
      const finding = parseFrontendReviewFinding(value, projectPath)
      return finding ? [finding] : []
    }),
    status,
    analysisStatus: artifactAvailable
      ? stringValue(summaryRecord?.analysis_status) || 'unavailable'
      : artifactPresent
        ? 'incomplete'
        : 'unavailable',
    available: artifactAvailable,
    comparisonFingerprint: stringValue(comparison?.fingerprint),
    inputFingerprint,
    score: artifactAvailable
      ? frontendQorScore(summaryRecord?.score, Boolean(inputFingerprint))
      : null,
    metrics: (artifactAvailable ? arrayValue(metricsRecord?.metrics) : []).flatMap(
      (value) => {
        const metric = recordValue(value)
        const rating = recordValue(metric?.rating)
        const id = stringValue(metric?.id)
        const numericValue = numberValue(metric?.value)
        if (!metric || !id || numericValue === null) return []
        const unit = stringValue(metric.unit)
        return [
          {
            id,
            label: stringValue(metric.display_name) || displayName(id),
            value: numericValue,
            display: formatQorMetric(numericValue, unit),
            unit,
            category: stringValue(metric.category) || 'quality',
            direction: stringValue(metric.direction) || 'trend_only',
            gate: rating?.gate === true,
            trend: rating?.trend === true,
          },
        ]
      },
    ),
    gates: (artifactAvailable ? arrayValue(summaryRecord?.gates) : []).flatMap(
      (value) => {
        const gate = recordValue(value)
        const firstMetric = recordValue(arrayValue(gate?.metrics)[0])
        const id = stringValue(gate?.id)
        const state = frontendGateState(gate?.state)
        if (!gate || !id || !state) return []
        return [
          {
            id,
            label: stringValue(gate.title) || displayName(id),
            state,
            actual: scalarValue(firstMetric?.actual),
            operator: stringValue(firstMetric?.operator),
            expected: scalarValue(firstMetric?.expected),
          },
        ]
      },
    ),
    hotspots: (artifactAvailable ? arrayValue(hotspotsRecord?.hotspots) : []).flatMap(
      (value, index) => {
        const hotspot = recordValue(value)
        const source = recordValue(hotspot?.source)
        const metricId = stringValue(hotspot?.metric_id)
        if (!hotspot || !metricId) return []
        return [
          {
            id: `${metricId}-${index}`,
            label: stringValue(hotspot.display_name) || displayName(metricId),
            severity: frontendHotspotSeverity(hotspot.severity),
            description: stringValue(hotspot.description),
            source: stringValue(source?.path),
          },
        ]
      },
    ),
  }
}

export function frontendQorForStepState(
  qor: FrontendStepQorAnalysis,
  state: string | null | undefined,
  options: FrontendQorStepStateOptions = {},
): FrontendStepQorAnalysis {
  const normalizedState = String(state || '')
    .trim()
    .toLowerCase()
  if (
    !options.running &&
    !options.stale &&
    CURRENT_QOR_STEP_STATES.has(normalizedState)
  ) {
    return qor
  }
  return {
    ...emptyDiagnostics,
    status: qor.status === 'unavailable' ? 'unavailable' : 'incomplete',
    analysisStatus: qor.status === 'unavailable' ? 'unavailable' : 'incomplete',
    available: false,
    comparisonFingerprint: '',
    inputFingerprint: '',
    score: null,
    metrics: [],
    gates: [],
    hotspots: [],
  }
}

export function parseFrontendHandoffClock(handoff: unknown): FrontendHandoffClock {
  const design = recordValue(recordValue(handoff)?.design) ?? recordValue(handoff)
  const source = design?.clock_port_source
  const clockPortSource =
    source === 'parameter' || source === 'declared'
      ? 'declared'
      : source === 'detected' || source === 'inferred'
        ? 'inferred'
        : source === 'none'
          ? 'none'
          : null
  return {
    clockPort:
      clockPortSource === 'none' ? null : stringValue(design?.clock_port) || null,
    clockPortSource,
    noClock: clockPortSource === 'none',
  }
}

export function parseFrontendReviewFinding(
  value: unknown,
  projectPath?: string,
): FrontendReviewFinding | null {
  const issue = recordValue(value)
  const evidence = recordValue(issue?.evidence)
  const rawFile =
    stringValue(issue?.file) ||
    stringValue(issue?.source) ||
    stringValue(evidence?.source)
  let file = normalizeLocalPath(rawFile).replace(/\\/g, '/')
  if (isAbsoluteLocalPath(rawFile)) {
    const root = normalizeLocalPath(projectPath ?? '')
      .replace(/\\/g, '/')
      .replace(/\/$/, '')
    if (!root || !file.startsWith(`${root}/`)) return null
    file = file.slice(root.length + 1)
  }
  const line = numberValue(issue?.line) ?? numberValue(evidence?.line)
  const message =
    stringValue(issue?.message) || stringValue(issue?.detail) || stringValue(issue?.title)
  if (
    !file ||
    file === '..' ||
    file.startsWith('../') ||
    /^[A-Za-z]:/.test(file) ||
    file.includes('\0') ||
    line === null ||
    !Number.isSafeInteger(line) ||
    line < 1 ||
    !message
  )
    return null
  const severity = issue?.severity
  return {
    severity: severity === 'error' || severity === 'warning' ? severity : 'info',
    code: stringValue(issue?.code) || stringValue(issue?.category) || 'review',
    message,
    file,
    line,
  }
}

function parseCoverage(
  metrics: unknown,
  score: unknown,
  report: unknown,
): FrontendCoverage {
  const metricPercent = (id: string) => {
    const metric = arrayValue(metrics)
      .map(recordValue)
      .find((metric) => metric?.id === id)
    const value = numberValue(metric?.value)
    return value !== null && metric?.unit === 'ratio' && value >= 0 && value <= 1
      ? value * 100
      : null
  }
  const coverage = recordValue(report)
  const owners = coverage?.status === 'ok' ? recordValue(coverage.by_ownership) : null
  const reportPercent = (kind: string) => {
    let covered = 0
    let total = 0
    for (const owner of ['design', 'cpu', 'third_party']) {
      const counts = recordValue(recordValue(owners?.[owner])?.[kind])
      if (!counts) continue
      const hits = numberValue(counts.covered)
      const points = numberValue(counts.total)
      if (hits === null || points === null || hits < 0 || hits > points) return null
      covered += hits
      total += points
    }
    return total ? (covered / total) * 100 : null
  }
  const component = arrayValue(recordValue(score)?.components)
    .map(recordValue)
    .find((item) => item?.id === 'code_coverage' && item.evaluated !== false)
  const earned = numberValue(component?.earned)
  const possible = numberValue(component?.possible)
  return {
    coverageScore:
      earned !== null &&
      possible !== null &&
      possible > 0 &&
      earned >= 0 &&
      earned <= possible
        ? (earned / possible) * 100
        : null,
    lineCoveragePct: reportPercent('line') ?? metricPercent('line_coverage'),
    branchCoveragePct: reportPercent('branch') ?? metricPercent('branch_coverage'),
  }
}

export function frontendQorStatusLabel(status: FrontendQorStatus): string {
  if (status === 'pass') return 'Pass'
  if (status === 'blocked') return 'Blocked'
  if (status === 'incomplete') return 'Incomplete'
  return 'Unavailable'
}

export function frontendQorStatusIcon(status: FrontendQorStatus): string {
  if (status === 'pass') return 'ri-shield-check-fill'
  if (status === 'blocked') return 'ri-shield-cross-fill'
  if (status === 'incomplete') return 'ri-shield-flash-line'
  return 'ri-shield-line'
}

export function frontendQorGateIcon(state: FrontendQorGate['state']): string {
  if (state === 'pass') return 'ri-checkbox-circle-fill tone-good'
  if (state === 'failed') return 'ri-close-circle-fill tone-bad'
  return 'ri-question-line tone-warn'
}

export function frontendQorGateEvidence(gate: FrontendQorGate): string {
  const actual = typeof gate.actual === 'number' ? gate.actual : null
  if (actual !== null) {
    const countRule = COUNT_GATE_EVIDENCE[gate.id]
    if (countRule) {
      const noun = actual === 1 ? countRule.singular : countRule.plural
      return `${actual} ${noun}; ${countRule.requirement}`
    }

    if (gate.id === 'simulation_cases_present') {
      return `${actual} simulation case${actual === 1 ? '' : 's'} produced; at least 1 required`
    }
  }

  if (gate.id === 'yosys_precheck') {
    if (gate.state === 'pass') return 'Yosys structural precheck completed successfully'
    if (gate.state === 'failed') return 'Yosys structural precheck did not pass'
    return `Yosys structural precheck is ${gate.state}`
  }
  if (gate.id === 'top_module_resolved') {
    if (gate.state === 'pass') return 'Top module resolved successfully'
    if (gate.state === 'failed') return 'Top module could not be resolved'
    return `Top module resolution is ${gate.state}`
  }

  if (!gate.operator || gate.actual === null || gate.expected === null) {
    return `Requirement ${gate.state}`
  }
  return `Actual: ${gate.actual}; required: ${gateOperatorPhrase(gate.operator)} ${gate.expected}`
}

function gateOperatorPhrase(operator: string): string {
  if (operator === '==') return 'exactly'
  if (operator === '!=') return 'not'
  if (operator === '>') return 'greater than'
  if (operator === '>=') return 'at least'
  if (operator === '<') return 'less than'
  if (operator === '<=') return 'at most'
  return operator
}

export function frontendQorHotspotIcon(severity: FrontendQorHotspot['severity']): string {
  if (severity === 'critical') return 'ri-close-circle-fill tone-bad'
  if (severity === 'warning') return 'ri-error-warning-fill tone-warn'
  return 'ri-information-fill'
}

function parseRecord(text: string | null | undefined): JsonRecord | null {
  if (!text) return null
  try {
    return recordValue(JSON.parse(text))
  } catch {
    return null
  }
}

function recordValue(value: unknown): JsonRecord | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as JsonRecord)
    : null
}

function arrayValue(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function numberValue(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function scalarValue(value: unknown): number | string | null {
  return numberValue(value) ?? (stringValue(value) || null)
}

function isFrontendQorStatus(value: string): value is FrontendQorStatus {
  return (
    value === 'pass' ||
    value === 'blocked' ||
    value === 'incomplete' ||
    value === 'unavailable'
  )
}

function frontendGateState(value: unknown): FrontendQorGate['state'] | null {
  const state = stringValue(value)
  return state === 'pass' ||
    state === 'failed' ||
    state === 'incomplete' ||
    state === 'unavailable'
    ? state
    : null
}

function frontendHotspotSeverity(value: unknown): FrontendQorHotspot['severity'] {
  const severity = stringValue(value)
  return severity === 'critical' || severity === 'warning' ? severity : 'info'
}

function frontendQorScore(
  value: unknown,
  inputSnapshotTracked: boolean,
): FrontendQorScore | null {
  const score = recordValue(value)
  const label = stringValue(score?.label)
  const numericValue = numberValue(score?.value)
  const maximum = numberValue(score?.maximum)
  const scoringVersion = numberValue(score?.scoring_version)
  const rawComponents = arrayValue(score?.components)
  const components = rawComponents.flatMap((value) => {
    const component = recordValue(value)
    const id = stringValue(component?.id)
    const componentLabel = stringValue(component?.label)
    const earned = numberValue(component?.earned)
    const possible = numberValue(component?.possible)
    const summary = frontendQorScoreComponentSummary(
      id,
      stringValue(component?.summary),
      inputSnapshotTracked,
    )
    if (
      !id ||
      !componentLabel ||
      earned === null ||
      possible === null ||
      possible <= 0 ||
      earned < 0 ||
      earned > possible ||
      !summary
    ) {
      return []
    }
    return [{ id, label: componentLabel, earned, possible, summary }]
  })
  if (
    !score ||
    !label ||
    numericValue === null ||
    maximum === null ||
    maximum <= 0 ||
    numericValue < 0 ||
    numericValue > maximum ||
    scoringVersion === null ||
    !Number.isInteger(scoringVersion) ||
    scoringVersion < 1 ||
    components.length === 0 ||
    components.length !== rawComponents.length ||
    Math.abs(components.reduce((total, item) => total + item.earned, 0) - numericValue) >
      0.11 ||
    Math.abs(components.reduce((total, item) => total + item.possible, 0) - maximum) >
      0.01
  ) {
    return null
  }
  return { label, value: numericValue, maximum, scoringVersion, components }
}

function frontendQorScoreComponentSummary(
  id: string,
  summary: string,
  inputSnapshotTracked: boolean,
): string {
  if (id !== 'reproducibility') return summary

  return summary
    .replace(
      /^(?:Input fingerprint (?:recorded|missing)|Input snapshot (?:tracked|not tracked));/,
      `Input snapshot ${inputSnapshotTracked ? 'tracked' : 'not tracked'};`,
    )
    .replace(
      'normalized outputs persisted.',
      'normalized input manifest and file list persisted.',
    )
    .replace(
      'normalized outputs incomplete.',
      'normalized input manifest or file list is incomplete.',
    )
}

function formatQorMetric(value: number, unit: string): string {
  if (unit === 'ratio') return `${Math.round(value * 1000) / 10}%`
  if (unit === 'boolean') return value === 1 ? 'Pass' : 'Fail'
  const formatted = new Intl.NumberFormat(formatLocale(), {
    maximumFractionDigits: Number.isInteger(value) ? 0 : 3,
  }).format(value)
  return unit && unit !== 'count' ? `${formatted} ${unit}` : formatted
}

function displayName(value: string): string {
  return value
    .split('_')
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}
