import { readProjectTextFile } from '@/utils/projectFiles'
import { record, text } from './reviewMeasurements'
import { sections } from './frontendSections'

export function reviewTarget(section: string) {
  return section === 'cdc' || section === 'rdc' ? 'clockcross' : section
}

export function reviewAction(section?: string) {
  const item = sections.review.find(([id]) => id === section)
  if (!item) return
  const target = reviewTarget(item[0])
  const label = target === 'clockcross' ? 'CDC + RDC' : item[1]
  return { target, label, step: 'review.' + item[0] }
}

export type ReviewAction = NonNullable<ReturnType<typeof reviewAction>>

export function failedCheckData(error: unknown) {
  return record(record(record(error)?.details)?.data)
}

export async function loadSelectedReview(
  root: string,
  action: ReviewAction,
  data: unknown,
) {
  const result = record(data)
  const selection = record(result?.selection)
  const path = text(selection?.report)
  if (
    result?.step !== action.step ||
    selection?.selector !== action.step ||
    selection?.target !== action.target
  )
    throw new Error('This ECC-FE runtime did not return the requested check.')
  return readReviewReport(root, action, path, { selection, state: text(result.state) })
}

export async function readReviewReport(
  root: string,
  action: ReviewAction,
  path: string,
  live?: { selection: Record<string, unknown>; state: string },
) {
  const relative = path.slice(root.length + 1)
  if (
    !path.startsWith(root + '/') ||
    !relative.startsWith(action.step + '-') ||
    !/^review\.[a-z_]+-[a-z0-9_]+\/review_fe\/report\/selected_review\.json$/.test(
      relative,
    )
  )
    throw new Error('Unexpected ECC-FE check report path.')
  const snapshot = record(JSON.parse(await readProjectTextFile(path)))
  const saved = record(snapshot?.selection)
  const report = record(snapshot?.review)
  const selection = live?.selection ?? saved
  const checks = record(selection?.checks)
  if (
    !report ||
    saved?.selector !== action.step ||
    saved.target !== action.target ||
    saved.report !== path ||
    !selection ||
    !text(selection.outcome) ||
    saved.outcome !== selection.outcome ||
    !checks ||
    !record(checks[action.target])
  )
    throw new Error('The check report does not match this run.')
  const blocked = text(selection.blocked_by)
  const reason = text(record(checks[blocked])?.reason)
  const chain = Object.keys(checks)
    .map((name) => {
      if (name === 'clockcross') return 'CDC + RDC'
      return sections.review.find(([id]) => id === name)?.[1] || name
    })
    .join(' → ')
  return {
    report,
    selection,
    path,
    chain,
    historical: !live,
    state: live?.state ?? (selection.outcome === 'passed' ? 'Success' : 'Incomplete'),
    warning: blocked ? 'Blocked by ' + blocked + (reason ? ' · ' + reason : '') : '',
  }
}

export type SelectedReview = Awaited<ReturnType<typeof loadSelectedReview>>
