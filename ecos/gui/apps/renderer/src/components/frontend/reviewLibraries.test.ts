import { expect, it } from 'vitest'
import { libraryChoices, parseLibrary, recommendedLibrary } from './reviewLibraries'

const tt = 'ICsprout55_9TSVT_tt_v1p2_25c_basic_nldm.lib'
it('recognizes basic libraries, legacy RC corners and negative temperatures', () => {
  expect(parseLibrary(tt)).toEqual({
    cell: 'SVT',
    corner: 'TT',
    voltage: '1.2 V',
    temperature: '25 °C',
  })
  expect(parseLibrary('ICsprout55_9TLVT_ss_v0p9_-40c_basic_nldm.lib')).toMatchObject({
    cell: 'LVT',
    corner: 'SS',
    voltage: '0.9 V',
    temperature: '-40 °C',
  })
  expect(parseLibrary('ics55_LLSC_H7CH_ff_rcbest_1p32_m40_nldm.lib')).toEqual({
    cell: 'H7CH',
    corner: 'FF · RCBEST',
    voltage: '1.32 V',
    temperature: '-40 °C',
  })
  expect(parseLibrary('ics55_LLSC_H7CR_typ_tt_1p2_25_nldm.lib')?.corner).toBe('TT')
})
it('keeps only contained standard cells and declines ambiguous recommendations', () => {
  const files = [
    'IP/STD_cell/' + tt,
    'IP/IO/' + tt,
    'unrecognized.lib',
    '../' + tt,
    '/root/' + tt,
    'ic055l_gpio3p3v_cdg_ff_v1p32_v2p75_125c_nldm.lib',
  ]
  const rows = libraryChoices('C:\\PDKs', files)
  expect(rows).toHaveLength(1)
  expect(recommendedLibrary(rows)?.path).toBe('C:\\PDKs\\IP\\STD_cell\\' + tt)
  expect(
    recommendedLibrary(libraryChoices('/pdk', [...files, 'other/' + tt])),
  ).toBeUndefined()
  expect(
    recommendedLibrary(libraryChoices('/pdk', [tt.replace('SVT', 'LVT')])),
  ).toBeUndefined()
})

it('distinguishes capacitance-only and RC corners in 1.10.102', () => {
  const rows = libraryChoices('/pdk', [
    'ics55_LLSC_H7CL_ff_cbest_1p32_125_nldm.lib',
    'ics55_LLSC_H7CR_ss_cworst_1p08_m40_nldm.lib',
  ])
  expect(rows.map((row) => row.corner)).toEqual(['FF · CBEST', 'SS · CWORST'])
})
