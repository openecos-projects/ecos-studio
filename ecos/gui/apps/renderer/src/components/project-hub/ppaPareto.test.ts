import { describe, expect, it } from 'vitest'
import { buildParetoScatterPoints } from './ppaPareto'

describe('PPA Pareto frontier', () => {
  it('keeps strict tradeoffs and ties, excluding points dominated on either or both axes', () => {
    const data = buildParetoScatterPoints([
      { id: 'small', fmaxMhz: 100, dieAreaUm2: 10 },
      { id: 'fast', fmaxMhz: 300, dieAreaUm2: 25 },
      { id: 'balanced', fmaxMhz: 200, dieAreaUm2: 20 },
      { id: 'baseline', fmaxMhz: 200, dieAreaUm2: 20, isBaseline: true },
      { id: 'same-area', fmaxMhz: 150, dieAreaUm2: 20 },
      { id: 'same-fmax', fmaxMhz: 200, dieAreaUm2: 22 },
      { id: 'worse', fmaxMhz: 175, dieAreaUm2: 30 },
    ])
    expect(data.frontier).toEqual([
      [100, 10],
      [200, 20],
      [300, 25],
    ])
    expect(
      data.points.filter(({ optimal }) => optimal).map(({ workspace }) => workspace.id),
    ).toEqual(['fast', 'balanced', 'baseline', 'small'])
    expect(
      data.points.find(({ workspace }) => workspace.id === 'baseline')?.workspace
        .isBaseline,
    ).toBe(true)
  })

  it('uses the selected axes and retains zero-valued measurements', () => {
    const workspaces = [
      { id: 'a', fmaxMhz: 200, dieAreaUm2: 20, qorScore: 90, totalPowerMw: 0 },
      { id: 'b', fmaxMhz: 100, dieAreaUm2: 10, qorScore: 0, totalPowerMw: 1 },
    ]
    expect(buildParetoScatterPoints(workspaces, 'fmax-power').frontier).toEqual([
      [200, 0],
    ])
    expect(buildParetoScatterPoints(workspaces, 'qor-area').frontier).toEqual([
      [0, 10],
      [90, 20],
    ])
  })

  it('drops missing and non-finite pairs without fabricating a frontier', () => {
    expect(
      buildParetoScatterPoints([
        { id: 'missing', fmaxMhz: 1 },
        { id: 'invalid', fmaxMhz: Infinity, dieAreaUm2: 2 },
        { id: 'invalid-area', fmaxMhz: 1, dieAreaUm2: NaN },
      ]),
    ).toEqual({ points: [], frontier: [] })
  })
})
