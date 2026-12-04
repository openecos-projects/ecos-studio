import { describe, expect, it } from 'vitest'
import { validateProjectManifestMutation } from './projectManifestMutationValidation'

describe('validateProjectManifestMutation create rtlImport', () => {
  it('accepts a create mutation without rtlImport', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
      }),
    ).not.toThrow()
  })

  it('accepts an exclusive filelist selection', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { filelist: '/inputs/files.f', verilog: [] },
      }),
    ).not.toThrow()
  })

  it('accepts an exclusive verilog selection', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { verilog: ['/inputs/a.v', '/inputs/b.v'] },
      }),
    ).not.toThrow()
  })

  it('accepts an exclusive ECC-FE handoff selection', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { feHandoff: '/inputs/handoff.json' },
      }),
    ).not.toThrow()
  })

  it('rejects selecting both a filelist and verilog files', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { filelist: '/inputs/files.f', verilog: ['/inputs/a.v'] },
      }),
    ).toThrow('only one of filelist, verilog or feHandoff')
  })

  it('rejects selecting both a handoff and another source', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { feHandoff: '/inputs/handoff.json', filelist: '/inputs/files.f' },
      }),
    ).toThrow('only one of filelist, verilog or feHandoff')
  })

  it('rejects an empty selection', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: {},
      }),
    ).toThrow('must set filelist, verilog or feHandoff')
  })

  it('rejects verilog entries that are not non-empty strings', () => {
    expect(() =>
      validateProjectManifestMutation({
        type: 'create',
        name: 'demo',
        designName: 'gcd',
        rtlImport: { verilog: ['/inputs/a.v', ' '] },
      }),
    ).toThrow('array of non-empty strings')
  })
})
