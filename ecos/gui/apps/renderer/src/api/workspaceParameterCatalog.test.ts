import { afterEach, expect, it, vi } from 'vitest'
import {
  invalidateWorkspaceParameterDisplayIndex,
  loadWorkspaceParameterCatalog,
  loadWorkspaceParameterDisplayIndex,
} from './workspaceParameterCatalog'

const get = vi.hoisted(() => vi.fn())
vi.mock('@/platform/desktop', () => ({
  getDesktopApi: () => ({ workspaceCreationModel: { get } }),
}))

afterEach(() => {
  invalidateWorkspaceParameterDisplayIndex()
  get.mockReset()
})

it('derives both indexes and entries from one raw discovery, including concurrent callers', async () => {
  const entry = { id: 'place.density', display_key: 'density', knob_id: 'place_density' }
  const model = { discovery: { parameterCatalog: [entry] } }
  get.mockResolvedValue(model)
  const [display, catalog] = await Promise.all([
    loadWorkspaceParameterDisplayIndex(),
    loadWorkspaceParameterCatalog(),
  ])
  expect(display).toEqual({ density: entry.id })
  expect(catalog.knobToParamIndex).toEqual({ place_density: entry.id })
  expect(catalog.model).toBe(model)
  expect((await loadWorkspaceParameterCatalog()).entries).toEqual([entry])
  expect(get).toHaveBeenCalledOnce()
  invalidateWorkspaceParameterDisplayIndex()
  await loadWorkspaceParameterCatalog()
  expect(get).toHaveBeenCalledTimes(2)
})

it('advertises geometry.mode only when present, even on a catalog without display keys', async () => {
  get.mockResolvedValue({ discovery: { parameterCatalog: [{ id: 'geometry.mode' }] } })
  expect(await loadWorkspaceParameterDisplayIndex()).toEqual({
    geometry_mode: 'geometry.mode',
  })
})

it('allows retry after failure and does not discard entries without display keys', async () => {
  get
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ discovery: { parameterCatalog: [{ id: 'legacy' }] } })
  expect(await loadWorkspaceParameterDisplayIndex()).toBeNull()
  expect(await loadWorkspaceParameterDisplayIndex()).toBeNull()
  expect((await loadWorkspaceParameterCatalog()).entries).toEqual([{ id: 'legacy' }])
  expect(get).toHaveBeenCalledTimes(2)
})
