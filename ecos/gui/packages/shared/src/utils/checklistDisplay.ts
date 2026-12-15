export type ChecklistDisplayState =
  | 'pass'
  | 'warning'
  | 'failed'
  | 'unavailable'
  | 'skipped'

export function isChecklistItemBlocked(item: {
  state?: string
  blocked?: boolean
}): boolean {
  return item.blocked === true || item.state?.trim().toLowerCase() === 'blocked'
}

export function checklistDisplayState(
  state: string | null | undefined,
  blocked?: boolean,
): ChecklistDisplayState {
  if (isChecklistItemBlocked({ state: state ?? '', blocked })) return 'failed'

  switch ((state ?? '').trim().toLowerCase()) {
    case 'pass':
    case 'passed':
    case 'success':
      return 'pass'
    case 'fail':
    case 'failed':
    case 'failure':
    case 'error':
    case 'warn':
    case 'warning':
    case 'attention':
      return 'warning'
    case 'skip':
    case 'skipped':
    case 'ignore':
    case 'ignored':
      return 'skipped'
    default:
      return 'unavailable'
  }
}
