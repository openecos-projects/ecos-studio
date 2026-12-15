import { describe, expect, it } from 'vitest'
import { computeStepLogDiff, searchAllStepLogs, stepLogKey } from './workbenchLogTools'

const synth = { stepName: 'Synthesis', tool: 'yosys' }
const sta = { stepName: 'STA', tool: 'ecc' }

describe('searchAllStepLogs', () => {
  const content = {
    [stepLogKey(synth)]:
      'Started\r\n\u001b[33mWarning: timing input rtl/top.sv:24\u001b[0m\r\n',
    [stepLogKey(sta)]: 'error: Timing not met\nWNS -0.15\n',
  }

  it('groups case-insensitive matching lines by step and includes source locations', () => {
    expect(searchAllStepLogs([synth, sta], content, { query: 'TIMING' })).toEqual({
      groups: [
        {
          ...synth,
          matchCount: 1,
          matches: [
            {
              lineNumber: 2,
              text: 'Warning: timing input rtl/top.sv:24',
              severity: 'warning',
              sourceLink: { file: 'rtl/top.sv', line: 24 },
            },
          ],
        },
        {
          ...sta,
          matchCount: 1,
          matches: [{ lineNumber: 1, text: 'error: Timing not met', severity: 'error' }],
        },
      ],
      matchCount: 2,
      truncated: false,
      regexError: null,
    })
  })

  it('filters severity and handles invalid regular expressions', () => {
    const segments = [synth, sta]
    expect(
      searchAllStepLogs(segments, content, {
        query: '^(WARNING|ERROR):',
        regex: true,
        severity: 'errors',
      }).groups.map(({ stepName }) => stepName),
    ).toEqual(['STA'])
    expect(
      searchAllStepLogs(segments, content, {
        query: 'timing',
        severity: 'warnings',
      }).matchCount,
    ).toBe(1)
    expect(searchAllStepLogs(segments, content, { query: '[' }).regexError).toBeNull()
    expect(
      searchAllStepLogs(segments, content, { query: '[', regex: true }),
    ).toMatchObject({ groups: [], regexError: 'syntax' })
    expect(searchAllStepLogs(segments, {}, { query: 'timing' }).matchCount).toBe(0)
  })

  it('caps matches per step and across the flow', () => {
    const segments = Array.from({ length: 7 }, (_, i) => ({
      ...synth,
      stepName: `Step ${i}`,
    }))
    const logs = Object.fromEntries(
      segments.map((segment) => [stepLogKey(segment), 'hit\n'.repeat(105)]),
    )
    const result = searchAllStepLogs(segments, logs, { query: 'hit' })
    expect(result).toMatchObject({ matchCount: 500, truncated: true })
    expect(result.groups.map(({ matchCount }) => matchCount)).toEqual([
      100, 100, 100, 100, 100,
    ])
    expect(
      searchAllStepLogs(
        [synth],
        { [stepLogKey(synth)]: 'hit\n'.repeat(100) },
        { query: 'hit' },
      ).truncated,
    ).toBe(false)
  })
})

describe('computeStepLogDiff', () => {
  it('ignores ECC run IDs and workspace directory segments in real tool logs', () => {
    const before = [
      '[ECC 20261205 07:38:04 UYudtzFD dm_config.cpp:51 Info initConfig] Read /work/base/design.sdc',
      '[STA 20261205 07:44:14 cgBwMaJD STAInterface.cpp:334 Info destroySTA] Wrote ./base/sta.log',
    ].join('\n')
    const after = [
      '[ECC 20261205 07:44:14 cgBwMaJD dm_config.cpp:51 Info initConfig] Read /work/current/design.sdc',
      '[STA 20261205 07:50:04 UYudtzFD STAInterface.cpp:334 Info destroySTA] Wrote ./current/sta.log',
    ].join('\n')
    const paths = {
      baselineWorkspacePath: '/work/base',
      currentWorkspacePath: '/work/current',
    }
    expect(computeStepLogDiff(before, after, paths)).toMatchObject({
      added: 0,
      removed: 0,
      unchanged: 2,
      hunks: [],
    })
    expect(computeStepLogDiff(before, after.replace('334', '335'), paths)).toMatchObject({
      added: 1,
      removed: 1,
      unchanged: 1,
    })
    expect(
      computeStepLogDiff(before, after, { ...paths, ignoreTimestamps: false }),
    ).toMatchObject({ added: 2, removed: 2, unchanged: 0 })
  })

  it('ignores timestamps and workspace prefixes while retaining real tool changes', () => {
    const before =
      '20261205 07:38:58 Loading /work/base/rtl/top.sv\n[00:00:03.101] WNS -0.10\n[1.00s] Done\n'
    const after =
      '20261205 08:45:23 Loading /work/current/rtl/top.sv\n[00:00:05.212] WNS -0.05\n[2.00s] Done\n'
    const paths = {
      baselineWorkspacePath: '/work/base',
      currentWorkspacePath: '/work/current',
    }
    const result = computeStepLogDiff(before, after, paths)
    expect(result).toMatchObject({ added: 1, removed: 1, unchanged: 2, truncated: false })
    expect(result.hunks[0]?.lines.map(({ kind }) => kind)).toEqual([' ', '-', '+', ' '])
    expect(
      computeStepLogDiff(before, after, { ...paths, ignoreTimestamps: false }),
    ).toMatchObject({ added: 3, removed: 3, unchanged: 0 })
  })

  it('keeps separate hunks with two lines of context and correct ranges', () => {
    const before = '0\n1\n2\n3\n4\n5\n6\n7\n8\n9\n10\n11\n12\n'
    const after = before.replace('2\n', '2\nadded\n').replace('10\n', '')
    const result = computeStepLogDiff(before, after)
    expect(result).toMatchObject({
      added: 1,
      removed: 1,
      unchanged: 12,
      truncated: false,
    })
    expect(
      result.hunks.map(({ oldStart, oldCount, newStart, newCount }) => [
        oldStart,
        oldCount,
        newStart,
        newCount,
      ]),
    ).toEqual([
      [2, 4, 2, 5],
      [9, 5, 10, 4],
    ])
  })

  it('preserves matching regions across logs that exceed the exact diff budget', () => {
    const middle = 'identical context\n'.repeat(2000)
    const result = computeStepLogDiff(
      'old\n' + middle + 'end before\n',
      'new\n' + middle + 'end after\n',
    )
    expect(result).toMatchObject({
      added: 2,
      removed: 2,
      unchanged: 2000,
      truncated: true,
    })
    expect(result.hunks).toHaveLength(2)
  })

  it('handles empty logs, pure additions, and bounded large diffs', () => {
    expect(computeStepLogDiff('', '')).toEqual({
      added: 0,
      removed: 0,
      unchanged: 0,
      hunks: [],
      truncated: false,
    })
    expect(computeStepLogDiff('', 'error\n').hunks[0]).toMatchObject({
      oldStart: 0,
      oldCount: 0,
      newStart: 1,
      newCount: 1,
    })
    const large = computeStepLogDiff('old\n'.repeat(10_000), 'new\n'.repeat(10_000))
    expect(large).toMatchObject({ truncated: true, added: 10_000, removed: 10_000 })
    expect(large.hunks.flatMap(({ lines }) => lines)).toHaveLength(600)
  })
})
