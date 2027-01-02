import { expect, it } from 'vitest'
import { normalizeGeometryMode, workspaceFlowOverrides } from './workspaceFlowDefaults'

it.each([
  [{ geometry_mode: 'lazy' }, 'lazy'],
  [{ 'geometry.mode': 'off' }, 'off'],
  [{ geometry: { mode: 'lazy', snapshot: true } }, 'lazy'],
  [{ geometry_snapshot: true }, 'eager'],
  [{ 'geometry.snapshot': false }, 'off'],
  [{ geometry: { snapshot: false } }, 'off'],
] as const)('normalizes an explicit geometry preference from %j', (params, mode) => {
  expect(workspaceFlowOverrides(params)).toEqual({ geometry_mode: mode })
})

it('does not mask an inherited mode with a default', () => {
  expect(workspaceFlowOverrides({ replay_enabled: false })).toEqual({
    replay_enabled: false,
  })
})

it('rejects malformed settings instead of enabling snapshots', () => {
  expect(() =>
    normalizeGeometryMode({ geometry_mode: null, geometry_snapshot: true }),
  ).toThrow('geometry.mode')
  expect(() => normalizeGeometryMode({ geometry_snapshot: 'false' })).toThrow(
    'geometry.snapshot',
  )
})
