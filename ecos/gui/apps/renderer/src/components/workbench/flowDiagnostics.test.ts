import { describe, expect, it } from 'vitest'
import { StepEnum } from '@/api/type'
import { detectFlowDiagnostics } from './flowDiagnostics'

describe('EDA diagnostics', () => {
  it.each([
    ['PlaceOpt: overflow', StepEnum.PLACEMENT],
    ['DreamPlace: density overflow', StepEnum.PLACEMENT],
    ['HPWL = inf', StepEnum.PLACEMENT],
    ['HPWL = nan', StepEnum.PLACEMENT],
    ['Using ics55_synthetic.tech', StepEnum.EMIR],
    ['missing EMIR technology file', StepEnum.EMIR],
    ['EMIR technology file is unset.', StepEnum.EMIR],
    ["EMIR technology file requires an absolute path, got 'tt.tech'.", StepEnum.EMIR],
    ["EMIR technology file does not exist or is not a file at '/a.tech'.", StepEnum.EMIR],
    ['EMIR still points to the legacy workspace test file.', StepEnum.EMIR],
    ['EMIR .tech file missing', StepEnum.EMIR],
    ['clock port clk not found', StepEnum.FLOORPLAN],
    ['SDC clock error', StepEnum.FLOORPLAN],
    ['Routing congestion and unrouted nets', StepEnum.ROUTING],
    ['DRC overflow', StepEnum.ROUTING],
  ] as const)('maps %s to a single config hint', (line, targetStep) => {
    expect(detectFlowDiagnostics(`${line}\n${line}`)).toEqual([
      expect.objectContaining({ targetStep }),
    ])
  })

  it('leaves ordinary progress output alone', () => {
    expect(
      detectFlowDiagnostics('PlaceOpt started\nHPWL = 41\nNo timing violations'),
    ).toEqual([])
  })
})

it('ignores clean counts and negations while keeping failures on the same line', () => {
  const clean = [
    '0 unrouted nets',
    'no unrouted nets',
    '0 unconstrained clocks',
    'no unconstrained clocks',
    '0 DRC violations',
    'no DRC violations',
    'DRC overflow: 0',
    'Unrouted nets = 0',
    'Unconstrained clocks: none',
    'no density overflow',
    'Routing congestion was not detected',
  ].join('\n')
  expect(detectFlowDiagnostics(clean)).toEqual([])
  expect(
    detectFlowDiagnostics(
      '0 DRC violations; 2 unrouted nets\nno unconstrained clocks; SDC clock invalid',
    ).map(({ id }) => id),
  ).toEqual(['clock', 'route'])
  expect(
    detectFlowDiagnostics('Iterations: 0\nUnrouted nets: 3').map(({ id }) => id),
  ).toEqual(['route'])
})
