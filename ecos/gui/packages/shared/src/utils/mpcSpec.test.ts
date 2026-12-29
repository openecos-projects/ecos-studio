import { describe, expect, it } from 'vitest'
import {
  isValidMpcSpecPath,
  MPC66_V1_PORTS,
  validateMpcManifest,
  validateMpcSpec,
} from './mpcSpec'

describe('validateMpcSpec', () => {
  it('returns usable designs and their validated pin metadata', () => {
    expect(
      validateMpcSpec({
        number: 1,
        designs: [
          {
            design_name: 'frame',
            io_pins: { number: 1, list: [{ name: 'clock' }] },
            core_template: { name: 'frame' },
          },
        ],
      }).designs,
    ).toMatchObject([
      {
        index: 0,
        declaredPinCount: 1,
        pins: [{ name: 'clock' }],
        coreTemplate: { name: 'frame' },
      },
    ])
  })

  it('rejects documents the renderer cannot display', () => {
    expect(() => validateMpcSpec({})).toThrow('must contain a designs array')
    expect(() => validateMpcSpec({ designs: [{ core_template: [] }] })).toThrow(
      'no design with a core_template object',
    )
    expect(() =>
      validateMpcSpec({
        designs: [
          {
            io_pins: { number: 2, list: [{ name: 'clock' }] },
            core_template: {},
          },
        ],
      }),
    ).toThrow('io_pins.number must match io_pins.list.length')
  })
})

describe('MPC manifest contracts', () => {
  it.each(['macro.json', 'macro.json.in'])(
    'recognizes a root-level %s for mpc66_v1',
    (name) => {
      expect(isValidMpcSpecPath('/kits/mpc/', `/kits/mpc/${name}`, 'mpc66_v1')).toBe(true)
      expect(isValidMpcSpecPath('/kits/mpc', `/kits/mpc/${name}`)).toBe(false)
      expect(isValidMpcSpecPath('/kits/mpc', `/kits/mpc/sub/${name}`, 'mpc66_v1')).toBe(
        false,
      )
      expect(isValidMpcSpecPath('/kits/mpc', `/kits/mpc-other/${name}`, 'mpc66_v1')).toBe(
        false,
      )
      expect(isValidMpcSpecPath('/kits/mpc', `/kits/mpc/${name}`, 'unknown')).toBe(false)
    },
  )

  it('defaults to the legacy manifest path', () => {
    expect(isValidMpcSpecPath('/kits/frame', '/kits/frame/spec/spec.json.in')).toBe(true)
    expect(
      isValidMpcSpecPath('/kits/frame', '/kits/frame/spec/spec.json.in', 'mpc66_v1'),
    ).toBe(false)
  })

  it('projects the User Kit manifest into the existing design preview', () => {
    const rtl = { sources: ['rtl/MacroTop.sv'], include_dirs: ['rtl'] }
    expect(validateMpcManifest({ rtl, describe: '' }, 'mpc66_v1')).toMatchObject({
      contractVersion: 'mpc66_v1',
      designs: [
        {
          index: 0,
          design: { design_name: 'MacroTop', describe: '' },
          coreTemplate: { interface: 'mpc66-v1', rtl, ports: MPC66_V1_PORTS },
        },
      ],
    })
    expect(
      validateMpcSpec({ rtl, top: 'CustomTop' }, 'mpc66_v1').designs[0].design
        .design_name,
    ).toBe('CustomTop')
    expect(MPC66_V1_PORTS.map(({ name, width }) => [name, width])).toEqual([
      ['clock', 1],
      ['reset', 1],
      ['io_in', 66],
      ['io_out', 66],
      ['io_oe', 66],
    ])
  })

  it.each([
    [{ rtl: { sources: [] } }, 'rtl.sources'],
    [{ rtl: { sources: [7] } }, 'rtl.sources'],
    [{ rtl: { sources: ['rtl/top.sv'] }, top: 'invalid top' }, 'top'],
    [{ rtl: { sources: ['rtl/top.sv'] }, describe: [] }, 'describe'],
  ])('rejects malformed mpc66_v1 manifest %j', (value, field) => {
    expect(() => validateMpcManifest(value, 'mpc66_v1')).toThrow(field)
  })
})
