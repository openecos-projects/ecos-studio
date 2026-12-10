// @vitest-environment happy-dom

import { ref } from 'vue'
import { afterEach, expect, it, vi } from 'vitest'
import { useWorkbenchLayout } from './useWorkbenchLayout'

vi.mock('@/composables/useHomeSnapshots', () => ({ useHomeSnapshots: () => ({}) }))
vi.mock('./workbenchV2I18n', () => ({
  useWorkbenchI18n: () => ({ label: (en: string) => en }),
}))

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['Place', 'placement', 'placement'],
  ['Place', 'placement', 'place'],
  ['GlobalRoute', 'routing', 'routing'],
  ['DetailRoute', 'routing', 'routing'],
  ['Route', 'routing', 'routing'],
  ['CTS', 'cts', 'cts'],
  ['DetailRoute', 'detail_route', 'detail_route'],
])('locates %s in %s using the %s grid', async (reportStep, step, prefix) => {
  const directory = `/workspace/${step}`
  const mapDir = `${directory}/feature/egr_congestion_map`
  const stem = `${prefix}_egr_union_overflow`
  const focusTarget = vi.fn()
  const steps = [
    { name: 'preplace', directory: '/workspace/preplace' },
    { name: 'routing', directory: '/workspace/routing' },
    { name: step, directory },
  ]
  vi.stubGlobal('ecosDesktop', {
    chipViewer: { focusTarget },
    workspaceResources: { getIndex: async () => ({ flow: { steps } }) },
    workspace: {
      readProjectBinaryFile: vi.fn().mockRejectedValue(new Error('missing display')),
      readOptionalProjectTextFile: async (path: string) =>
        path === `${mapDir}/${stem}.csv` ? '1,12' : null,
      readProjectTextFile: async (path: string) => {
        expect(path).toBe(`${mapDir}/layout.csv`)
        return 'pixel_row,pixel_col,lx,ly,ux,uy\n0,0,0,0,10,10\n0,1,10,0,20,10'
      },
    },
  })
  const report = vi.fn()
  await useWorkbenchLayout(ref('/workspace'), report).focusCongestion(
    reportStep,
    'egr',
    'union',
  )
  expect(report).not.toHaveBeenCalled()
  expect(focusTarget).toHaveBeenCalledWith({
    workspacePath: '/workspace',
    step,
    kind: 'bbox',
    overlay: 'egr',
    overlayName: stem,
    bbox: [10, 0, 20, 10],
  })
})
