import zhCN from '@/i18n/zh-CN'
import { describe, expect, it } from 'vitest'
import {
  checklistBadgeLabel,
  checklistBadgeTone,
  parseChecklistEvidence,
} from './checklistEvidenceFormat'

describe('parseChecklistEvidence', () => {
  it('humanizes object fields and formats the values of nested arrays', () => {
    expect(
      parseChecklistEvidence(
        '{"timing_slack_ns":-0.012345,"isReady":false,"DRCCount":[2,null],"empty":{}}',
      ),
    ).toEqual({
      kind: 'object',
      rows: [
        { label: 'Timing slack ns', value: { kind: 'text', text: '-0.012345' } },
        { label: 'Is Ready', value: { kind: 'text', text: 'No' } },
        {
          label: 'DRC Count',
          value: {
            kind: 'array',
            rows: [
              { label: '0', value: { kind: 'text', text: '2' } },
              { label: '1', value: { kind: 'text', text: '—' } },
            ],
          },
        },
        { label: 'Empty', value: { kind: 'text', text: 'No fields' } },
      ],
    })
  })

  it('recognizes empty and nonempty arrays', () => {
    expect(parseChecklistEvidence('[]')).toEqual({ kind: 'text', text: 'No items' })
    expect(parseChecklistEvidence('[true]')).toEqual({
      kind: 'array',
      rows: [{ label: '0', value: { kind: 'text', text: 'Yes' } }],
    })
  })

  it.each(['plain report', '{"incomplete":', '"a string"', '42', 'null'])(
    'leaves %s as plain evidence',
    (text) => {
      expect(parseChecklistEvidence(text)).toBeNull()
    },
  )

  it('bounds the preview of large records', () => {
    const text = JSON.stringify(Array.from({ length: 500 }, (_, index) => index))
    const preview = parseChecklistEvidence(text)
    expect(preview?.kind).toBe('array')
    if (preview?.kind !== 'array') throw new Error('Expected array evidence')
    expect(preview.rows).toHaveLength(201)
    expect(preview.rows[preview.rows.length - 1]?.value).toEqual({
      kind: 'text',
      text: 'See Raw JSON',
    })
  })
})

describe('checklistBadgeTone', () => {
  it.each([
    ['PASS', false, 'success'],
    ['attention', false, 'warn'],
    ['warn', false, 'warn'],
    ['warning', false, 'warn'],
    ['fail', false, 'warn'],
    ['failed', false, 'warn'],
    ['failed', true, 'danger'],
    ['blocked', false, 'danger'],
    ['attention', true, 'danger'],
    ['unavailable', false, 'neutral'],
    ['ignored', false, 'neutral'],
  ])('uses %s and its blocked flag (%s) to select %s', (state, blocked, tone) => {
    expect(checklistBadgeTone(state, blocked)).toBe(tone)
  })
})

describe('checklistBadgeLabel', () => {
  it.each([
    [' success ', false, 'pass'],
    ['failed', false, 'warning'],
    ['failed', true, 'failed'],
    [' BLOCKED ', false, 'failed'],
    ['ignore', false, 'skipped'],
    ['unknown', false, 'unavailable'],
  ])('displays %s (blocked=%s) as %s', (state, blocked, label) => {
    expect(checklistBadgeLabel(state, blocked)).toBe(label)
  })
})

it('translates preview values and the raw JSON fallback', () => {
  const preview = parseChecklistEvidence(
    JSON.stringify({
      enabled: true,
      disabled: false,
      notes: [],
      ...Object.fromEntries(
        Array.from({ length: 200 }, (_, index) => [`field_${index}`, index]),
      ),
    }),
    (key) => zhCN[key],
  )
  expect(preview).toMatchObject({
    kind: 'object',
    rows: expect.arrayContaining([
      { label: 'Enabled', value: { kind: 'text', text: '是' } },
      { label: 'Disabled', value: { kind: 'text', text: '否' } },
      { label: 'Notes', value: { kind: 'text', text: '无条目' } },
      { label: '更多', value: { kind: 'text', text: '查看原始 JSON' } },
    ]),
  })
})
