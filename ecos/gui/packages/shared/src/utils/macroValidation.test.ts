import { expect, it } from 'vitest'
import { validateMacroPlacementsProposal as validate } from './macroValidation'
const a = { instance: 'a', orientation: 'R0', x: 1, y: 1, width: 2, height: 3 }
const options = {
  dieArea: { lx: 0, ly: 0, hx: 10, hy: 10 },
  coreArea: null,
  beforePlacements: [],
  placements: [a],
}
it('permits touching edges and blocks a rotated interior collision', () => {
  const b = { ...a, instance: 'b', x: 3 }
  expect(validate({ ...options, placements: [a, b] }).passed).toBe(true)
  expect(
    validate({ ...options, placements: [{ ...a, orientation: 'R90' }, b] }).issues[0]
      ?.code,
  ).toBe('collision')
  expect(validate({ ...options, placements: [a, b], haloUm: 0.5 })).toMatchObject({
    passed: true,
    warningCount: 1,
  })
})
it('uses core bounds and reports invalid MPC66 input', () => {
  expect(
    validate({
      ...options,
      coreArea: { lx: 2, ly: 0, hx: 9, hy: 9 },
      mpcManifest: {},
    }).issues.map((i) => i.code),
  ).toEqual(['bounds', 'mpc66_v1'])
  expect(
    validate({
      ...options,
      placements: [a, { ...a, y: Infinity, orientation: 'broken' }],
    }).passed,
  ).toBe(false)
})
