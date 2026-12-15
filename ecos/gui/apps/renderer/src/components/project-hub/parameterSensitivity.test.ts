import { describe, expect, it } from 'vitest'
import { analyzeParameterSensitivity } from './parameterSensitivity'

const workspaces = [1, 2, 3, 4].map((value) => ({
  id: `ws-${value}`,
  setupWnsNs: value - 5,
  fmaxMhz: value * 10,
  dieAreaUm2: value * 100,
  drcCount: 0,
  qorScore: value * 5,
  workspaceParameters: {
    'place.density': value * 0.1,
    'route.effort': 5 - value,
    'route.noise': value % 2,
    constant: 2,
    flag: value % 2 === 0,
    string: String(value),
  },
}))

describe('parameter sensitivity', () => {
  it('ranks paired numeric variations by absolute Pearson correlation', () => {
    const [density, effort, noise] = analyzeParameterSensitivity(workspaces, 'fmaxMhz')
    expect(density).toMatchObject({
      key: 'place.density',
      min: 0.1,
      max: 0.4,
      direction: 'higher-better',
      sampleCount: 4,
    })
    expect(density.spread).toBeCloseTo(0.3)
    expect(density.impactScore).toBeCloseTo(1)
    expect(effort).toMatchObject({ key: 'route.effort', direction: 'lower-better' })
    expect(noise.impactScore).toBeCloseTo(1 / Math.sqrt(5))
    expect(analyzeParameterSensitivity(workspaces)).toHaveLength(3)
  })

  it('reverses the direction for minimized metrics and reports flat targets with zero impact', () => {
    expect(analyzeParameterSensitivity(workspaces, 'dieAreaUm2')[0].direction).toBe(
      'lower-better',
    )
    expect(
      analyzeParameterSensitivity(workspaces, 'drcCount').every(
        (row) => row.impactScore === 0 && row.direction === null,
      ),
    ).toBe(true)
  })

  it('uses only finite measurements paired with finite parameters', () => {
    const rows = analyzeParameterSensitivity(
      [
        { id: 'a', qorScore: 0, workspaceParameters: { varied: 1, sparse: 1 } },
        { id: 'b', qorScore: 10, workspaceParameters: { varied: 2, sparse: null } },
        { id: 'c', qorScore: NaN, workspaceParameters: { varied: 50, sparse: 2 } },
        { id: 'd', qorScore: 30, workspaceParameters: { varied: Infinity } },
      ],
      'qorScore',
    )
    expect(rows).toEqual([
      {
        key: 'varied',
        min: 1,
        max: 2,
        spread: 1,
        impactScore: expect.closeTo(1),
        direction: 'higher-better',
        sampleCount: 2,
      },
    ])
    expect(analyzeParameterSensitivity(workspaces.slice(0, 1))).toEqual([])
  })
})
