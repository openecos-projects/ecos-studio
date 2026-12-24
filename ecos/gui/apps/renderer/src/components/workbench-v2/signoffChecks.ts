import { checklistDisplayState, type ChecklistFinding } from '@ecos-studio/shared'
import { stepToken } from './workspaceJourney'

// The flow can continue after a non-blocking failure. Signoff still audits it as failed.
export function signoffState(state: string, blocked = false) {
  if (/^(fail|failed|failure|error)$/i.test(state.trim())) return 'failed'
  return checklistDisplayState(state, blocked)
}

export function isDrvCheck({ id, step, category, title }: ChecklistFinding) {
  return (
    /(?:^|[._-])drv(?:$|[._-])/i.test(id) ||
    stepToken(category) === 'drv' ||
    stepToken(step) === 'drv' ||
    (stepToken(step) === 'sta' &&
      /max[ _-]*(transition|capacitance|fanout)/i.test(id + ' ' + title))
  )
}

export function isMacroGds(id: string) {
  return /(?:^|[.])missing_macro_gds$|^quality\.gds\.macro_complete$|^GATE_GDS_COMPLETENESS$/i.test(
    id,
  )
}

export function missingMacroGds(findings: ChecklistFinding[]) {
  return findings.filter(
    (f) =>
      isMacroGds(f.id) &&
      (f.blocked ||
        !/^(pass|passed|success|succeeded|resolved|inactive)$/i.test(f.state)),
  )
}
