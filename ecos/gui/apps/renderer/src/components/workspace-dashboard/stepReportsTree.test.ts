import { expect, it } from 'vitest'
import { buildStepReportsTree, reportRelativePath } from './stepReportsTree'

const files = [
  { label: 'report/summary.rpt', path: '/report/summary.rpt' },
  { label: 'reports/sta/SS/max_fanout.rpt', path: '/reports/sta/SS/max_fanout.rpt' },
  { label: 'report/drc/rules.rpt', path: '/report/drc/rules.rpt' },
  { label: 'report/sta/FF/setup.rpt', path: '/report/sta/FF/setup.rpt' },
]

it('groups and sorts folders before files after stripping report roots', () => {
  expect(reportRelativePath('REPORTS\\sta\\TT.rpt')).toBe('sta/TT.rpt')
  expect(buildStepReportsTree(files).map((node) => node.name)).toEqual([
    'drc',
    'sta',
    'summary.rpt',
  ])
  expect(buildStepReportsTree(files)[1]).toMatchObject({
    name: 'sta',
    children: [{ name: 'FF' }, { name: 'SS' }],
  })
})

it('filters by case-insensitive path or filename while preserving ancestors', () => {
  for (const query of ['MAX_FANOUT', 'STA/SS']) {
    expect(buildStepReportsTree(files, query)).toEqual([
      expect.objectContaining({
        name: 'sta',
        children: [
          expect.objectContaining({
            name: 'SS',
            children: [
              expect.objectContaining({
                name: 'max_fanout.rpt',
                relativePath: 'sta/SS/max_fanout.rpt',
                file: files[1],
              }),
            ],
          }),
        ],
      }),
    ])
  }
  expect(buildStepReportsTree(files, 'power')).toEqual([])
})

it('preserves a nested reports directory inside the report root', () => {
  const nested = {
    label: 'report/reports/summary.rpt',
    path: '/report/reports/summary.rpt',
  }
  expect(buildStepReportsTree([files[0], nested])).toMatchObject([
    {
      name: 'reports',
      type: 'folder',
      children: [{ relativePath: 'reports/summary.rpt', file: nested }],
    },
    { relativePath: 'summary.rpt', file: files[0] },
  ])
})
