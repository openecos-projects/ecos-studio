import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  failedCheckData,
  loadSelectedReview,
  readReviewReport,
  reviewAction,
} from './selectedReview'

const read = vi.hoisted(() => vi.fn())
vi.mock('@/utils/projectFiles', () => ({ readProjectTextFile: read }))

const action = reviewAction('timing')!
const selection = {
  selector: 'review.timing',
  report: '/work/review.timing-123_/review_fe/report/selected_review.json',
  target: 'timing',
  outcome: 'failed',
  blocked_by: 'mapping',
  checks: {
    yosys_precheck: { status: 'success' },
    mapping: { status: 'failed', reason: 'Missing Liberty' },
    timing: { status: 'skipped' },
  },
  outcomes: { yosys_precheck: 'passed', mapping: 'failed', timing: 'skipped' },
}
const data = { step: action.step, selection, state: 'Incomplete' }

describe('Single Review checks', () => {
  beforeEach(() => read.mockReset())

  it('selects only Review children and identifies shared ClockCross results', () => {
    expect(reviewAction('configuration')).toBeUndefined()
    expect(reviewAction('review')).toBeUndefined()
    expect(reviewAction('cdc')).toEqual({
      target: 'clockcross',
      label: 'CDC + RDC',
      step: 'review.cdc',
    })
    expect(reviewAction('rdc')).toEqual({
      target: 'clockcross',
      label: 'CDC + RDC',
      step: 'review.rdc',
    })
    expect(action.step).toBe('review.timing')
  })

  it('keeps a failed prerequisite and its diagnostic report visible', async () => {
    read.mockResolvedValueOnce(JSON.stringify({ selection, review: { issues: [] } }))
    const result = await loadSelectedReview(
      '/work',
      action,
      failedCheckData({ details: { data } }),
    )
    expect(result.warning).toContain('Missing Liberty')
    expect(result.chain).toBe('Structure → Mapping & area → Timing')
    expect(result.state).toBe('Incomplete')
  })

  it('loads a saved diagnostic without claiming a fresh result', async () => {
    read.mockResolvedValueOnce(JSON.stringify({ selection, review: { issues: [] } }))
    expect(await readReviewReport('/work', action, selection.report)).toMatchObject({
      historical: true,
      state: 'Incomplete',
      warning: expect.stringContaining('Missing Liberty'),
    })
    read.mockResolvedValueOnce(
      JSON.stringify({ selection: { ...selection, target: 'power' }, review: {} }),
    )
    await expect(readReviewReport('/work', action, selection.report)).rejects.toThrow(
      /match/,
    )
  })

  it('rejects foreign paths and unrelated reports', async () => {
    await expect(
      loadSelectedReview('/work', action, {
        ...data,
        selection: { ...selection, report: '/work/../file' },
      }),
    ).rejects.toThrow(/path/)
    await expect(
      loadSelectedReview('/work', reviewAction('power')!, data),
    ).rejects.toThrow(/requested/)
    expect(read).not.toHaveBeenCalled()
    read.mockResolvedValueOnce(
      JSON.stringify({
        selection: { ...selection, selector: 'review.power' },
        review: { issues: [] },
      }),
    )
    await expect(loadSelectedReview('/work', action, data)).rejects.toThrow(/match/)
  })
})
