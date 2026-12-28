import { expect, it } from 'vitest'
import { fixture } from './fixture'
import { stepDirectoryLookup } from './stepDirectoryLookup'

it('uses the latest KLayout ledger directory and state, even when indices differ', async (ctx) => {
  const { put, workspacePath } = await fixture(ctx)
  await put('home/flow.json', {
    steps: [
      { name: 'gds_lvs', directory: '28_gds_lvs_klayout', state: 'Failed' },
      { name: 'gds_lvs', directory: '21_custom', state: 'Success' },
      { name: 'chip_finish', directory: 'missing' },
    ],
  })
  await put('28_gds_lvs_klayout/feature/gds_lvs.step.json', { stale: true })
  await put('21_custom/feature/gds_lvs.step.json', { current: true })
  await put('23_chip_finish_klayout/feature/chip_finish.step.json', { stale: true })
  const { step } = await stepDirectoryLookup(workspacePath)
  const latest = step('gds_lvs')
  expect(latest.state).toBe('Success')
  expect(await latest.feature()).toEqual({ current: true })
  expect(step('chip_finish').id).toBeNull()
  expect(() => step('../gds_lvs')).toThrow('Unknown analysis step')
})

it.for([
  'macro_placement_placeopt',
  'macroPlacement_dreamplace',
  'macro_placement_dreamplace',
])(
  'recognizes alternative %s without a ledger and prefers the current ECC base',
  async (legacy, ctx) => {
    const { put, workspacePath } = await fixture(ctx)
    await put('02_' + legacy + '/feature/macroPlacement.step.json', { legacy: true })
    const first = await stepDirectoryLookup(workspacePath)
    expect(await first.step('macro_placement').feature()).toEqual({ legacy: true })
    await put('04_macro_placement_ecc/feature/macro_placement.step.json', {
      current: true,
    })
    const next = await stepDirectoryLookup(workspacePath)
    expect(await next.step('macro_placement').feature()).toEqual({ current: true })
  },
)
