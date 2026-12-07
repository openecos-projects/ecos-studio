import type {
  EccSignoffReviewDetail,
  EccWorkspaceInspectSignoffResult,
} from '../contracts/eccRuntime.ts'
import { checklistDisplayState } from './checklistDisplay.ts'
import { normalizeFlowStepName } from './flowStepRegistry.ts'

type Finding = {
  id?: string
  step?: string
  category?: string
  state?: string
  blocked?: boolean
}

const advisorySteps = ['antennacheck', 'emir'] as const

function stepToken(step: string): string {
  return step
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
}

export function isAdvisoryChecklistStep(step: string): boolean {
  const token = normalizeFlowStepName(step)
  return advisorySteps.some((advisory) => advisory === token)
}

export function isAdvisoryFlowCompletedFinding(finding: Finding): boolean {
  return (
    isAdvisoryChecklistStep(finding.step ?? '') &&
    finding.category?.trim().toLowerCase() === 'flow' &&
    /^flow\.(?:antenna_check|antennacheck|emir)\.completed$/i.test(
      finding.id?.trim() ?? '',
    ) &&
    finding.state?.trim().toLowerCase() === 'warning' &&
    !finding.blocked
  )
}

export function advisoryStepHasAnomaly(
  step: string,
  stepSucceeded: boolean,
  findingsForStep: readonly Finding[],
): boolean {
  const token = stepToken(step)
  return (
    !stepSucceeded ||
    findingsForStep.some((finding) => {
      if (finding.step !== undefined && stepToken(finding.step) !== token) return false
      if (isAdvisoryFlowCompletedFinding(finding)) return false
      const state = checklistDisplayState(finding.state, finding.blocked)
      return state !== 'pass' && state !== 'skipped'
    })
  )
}

function cleanAdvisorySteps(
  findings: readonly Finding[],
  successfulSteps: ReadonlySet<string>,
): ReadonlySet<string> {
  const successfulTokens = new Set([...successfulSteps].map(stepToken))
  return new Set(
    advisorySteps.filter(
      (step) => !advisoryStepHasAnomaly(step, successfulTokens.has(step), findings),
    ),
  )
}

export function reconcileAdvisoryChecklistFindings<
  T extends {
    id: string
    step: string
    category: string
    state: string
    blocked: boolean
  },
>(findings: readonly T[], successfulSteps: ReadonlySet<string>): T[] {
  const cleanSteps = cleanAdvisorySteps(findings, successfulSteps)
  return findings.map((finding) =>
    isAdvisoryFlowCompletedFinding(finding) && cleanSteps.has(stepToken(finding.step))
      ? { ...finding, state: 'pass', blocked: false }
      : finding,
  )
}

export function reconcileAdvisoryStepChecklistStatus<T extends string | undefined>(
  stepName: string,
  state: string,
  checklistStatus: T,
  findingsForStep: readonly Finding[],
): T | 'passed' {
  return isAdvisoryChecklistStep(stepName) &&
    state === 'succeeded' &&
    checklistStatus === 'attention' &&
    !advisoryStepHasAnomaly(stepName, true, findingsForStep)
    ? 'passed'
    : checklistStatus
}

function isCleanCompletionDetail(
  detail: EccSignoffReviewDetail,
  cleanSteps: ReadonlySet<string>,
): boolean {
  if (detail.kind !== 'flow' || detail.state !== 'warning') return false
  const labelStep = /^(antenna_check|antennacheck|emir)\s+flow\s+completed$/i.exec(
    detail.label ?? '',
  )?.[1]
  if (labelStep) return cleanSteps.has(stepToken(labelStep))
  return (
    detail.evidence?.some((evidence) => {
      const step = /\/steps\/(antenna_check|antennacheck|emir)$/i.exec(
        evidence.selector ?? '',
      )?.[1]
      return step !== undefined && cleanSteps.has(stepToken(step))
    }) ?? false
  )
}

function attentionSummary(count: number): string {
  return `${count} attention-only checklist requirement${count === 1 ? '' : 's'}`
}

export function reconcileAdvisorySignoffAssessment(
  signoff: EccWorkspaceInspectSignoffResult,
  findings: readonly {
    id: string
    step: string
    category: string
    state: string
    blocked: boolean
  }[],
  successfulSteps: ReadonlySet<string>,
): EccWorkspaceInspectSignoffResult {
  const cleanSteps = cleanAdvisorySteps(findings, successfulSteps)
  if (!cleanSteps.size) return signoff

  let removedCount = 0
  const risks = signoff.risks.flatMap((risk) => {
    if (risk.severity !== 'warning') return [risk]
    const details = risk.details.filter(
      (detail) => !isCleanCompletionDetail(detail, cleanSteps),
    )
    if (details.length === risk.details.length) return [risk]
    removedCount += risk.details.length - details.length
    return details.length
      ? [{ ...risk, details, summary: attentionSummary(details.length) }]
      : []
  })
  if (!removedCount) return signoff

  const groups = signoff.groups.map((group) => {
    if (group.id !== 'reports' || group.status !== 'attention') return group
    const available =
      group.available +
      Math.min(removedCount, Math.max(0, group.expected - group.available))
    const reportsRisk = risks.find((risk) => /^reports signoff\b/i.test(risk.title))
    if (available >= group.expected && !reportsRisk) {
      return {
        ...group,
        available,
        status: 'ready' as const,
        summary: `${available} of ${group.expected} requirements ready`,
      }
    }
    return { ...group, available, summary: reportsRisk?.summary ?? group.summary }
  })
  const status =
    groups.some((group) => group.status === 'blocked') ||
    risks.some((risk) => risk.severity !== 'warning')
      ? 'blocked'
      : groups.some((group) => group.status === 'attention') || risks.length
        ? 'attention'
        : 'ready'
  return { ...signoff, groups, risks, status }
}
