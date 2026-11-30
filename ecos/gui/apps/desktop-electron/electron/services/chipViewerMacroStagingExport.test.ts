import { expect, it } from 'vitest'
import { parseExportedMacroStaging } from './chipViewerMacroStagingExport'

it('restores current Tcl placements for unplaced macros in the export', () => {
  const macro = {
    master: 'SRAM',
    widthDbu: 1000,
    heightDbu: 2000,
    orient: 'R0',
    placed: false,
  }
  const previous = { xDbu: 123, yDbu: 456 }
  const raw = JSON.stringify({
    schema: 1,
    dbuPerMicron: 1000,
    dieArea: { lx: 0, ly: 0, hx: 10_000, hy: 10_000 },
    macros: [
      { ...macro, name: 'updated', savedPlacement: previous },
      { ...macro, name: 'export_only', savedPlacement: previous },
      { ...macro, name: 'fixed', placed: true, xDbu: 100, yDbu: 200 },
    ],
  })
  const { defComponents, manifest } = parseExportedMacroStaging(raw, [
    { instance: 'updated', orientation: 'R90', x: 1.25, y: 2.5 },
    { instance: 'fixed', orientation: 'R90', x: 3, y: 4 },
  ])
  expect(manifest.macros).toMatchObject([
    {
      name: 'updated',
      placed: false,
      orient: 'R90',
      savedPlacement: { xDbu: 1250, yDbu: 2500 },
    },
    { name: 'export_only', orient: 'R0', savedPlacement: previous },
    { name: 'fixed', placed: true, orient: 'R0' },
  ])
  expect(manifest.macros[2].savedPlacement).toBeUndefined()
  expect(defComponents.components[0]).toMatchObject({ placed: false, orient: 'N' })
})
