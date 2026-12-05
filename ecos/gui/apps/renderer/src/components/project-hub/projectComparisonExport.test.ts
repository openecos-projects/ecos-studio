import { describe, expect, it } from 'vitest'
import { buildProjectComparisonMarkdown } from './projectComparisonExport'

const input = {
  projectName: 'Demo | <Chip>',
  projectRoot: '/projects/demo\n# injected',
  targets: { targetFrequencyMhz: 150, maxDrcCount: 0, notes: 'Verify [STA]' },
  workspaces: [
    {
      id: 'baseline',
      fmaxMhz: 100,
      dieAreaUm2: 50,
      totalPowerMw: 2,
      drcCount: 0,
      isBaseline: true,
    },
    { id: 'sweep-a', fmaxMhz: 200, dieAreaUm2: 65, totalPowerMw: 1 },
    { id: 'dominated', fmaxMhz: 90, dieAreaUm2: 100, totalPowerMw: 3 },
  ],
  a: {
    id: 'baseline',
    metrics: { frequencyMhz: 100, drcCount: 0 },
    parameters: { unchanged: 1, note: 'a|b\nc', removed: true },
  },
  b: {
    id: 'sweep-a',
    metrics: { frequencyMhz: 200 },
    parameters: { unchanged: 1, note: '<value>', added: 2 },
  },
}

describe('project comparison export', () => {
  it('reports spec outcomes, the frontier, PPA deltas and changed parameters', () => {
    const report = buildProjectComparisonMarkdown(input)
    expect(report).toContain('# Project Comparison — Demo \\| &lt;Chip&gt;')
    expect(report).toContain('**Project path** /projects/demo \\# injected')
    expect(report).toContain(
      '| Frequency | ≥ 150 MHz | 100 MHz (fail) | 200 MHz (pass) |',
    )
    expect(report).toContain('| DRC violations | ≤ 0 | 0 (pass) | — (pending) |')
    expect(report).toContain('**Notes** Verify \\[STA\\]')
    expect(report).toContain('| baseline | 100 MHz | 50 µm² | 0 | Yes |')
    expect(report).toContain('| sweep-a | 200 MHz | 65 µm² | — | — |')
    expect(report).not.toContain('dominated')
    expect(report).toContain(
      '| Frequency | 100 MHz | 200 MHz | +100 MHz (+100 %) | improvement |',
    )
    expect(report).toContain('| note | a\\|b c | &lt;value&gt; |')
    expect(report).toContain('| added | — | 2 |')
    expect(report).toContain('| removed | true | — |')
    expect(report).not.toContain('| unchanged |')
  })

  it('honors the selected axes and describes empty sections', () => {
    expect(buildProjectComparisonMarkdown({ ...input, axes: 'fmax-power' })).toContain(
      '| sweep-a | 200 MHz | 1 mW | — | — |',
    )
    const report = buildProjectComparisonMarkdown({
      ...input,
      targets: null,
      workspaces: [],
      b: { ...input.b, parameters: input.a.parameters },
    })
    expect(report).toContain('No design targets configured.')
    expect(report).toContain('No workspaces have both axis metrics.')
    expect(report).toContain('No parameter differences.')
  })
})
