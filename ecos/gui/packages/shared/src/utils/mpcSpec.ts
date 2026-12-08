export type MpcContractVersion = 'legacy_spec_v0' | 'mpc66_v1'

export const MPC66_V1_INTERFACE = 'mpc66-v1'
export const MPC66_V1_PORTS = [
  { name: 'clock', direction: 'input', width: 1 },
  { name: 'reset', direction: 'input', width: 1 },
  { name: 'io_in', direction: 'input', width: 66 },
  { name: 'io_out', direction: 'output', width: 66 },
  { name: 'io_oe', direction: 'output', width: 66 },
] as const

export const MPC_SPEC_PATHS = {
  legacy_spec_v0: ['spec/spec.json.in'],
  mpc66_v1: ['macro.json', 'macro.json.in'],
} as const

export function isValidMpcSpecPath(
  mpcPath: string,
  specPath: string,
  contractVersion: unknown = 'legacy_spec_v0',
): boolean {
  if (contractVersion !== 'legacy_spec_v0' && contractVersion !== 'mpc66_v1') {
    return false
  }
  const root = mpcPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const path = specPath.replace(/\\/g, '/').replace(/\/+$/, '')
  return (
    Boolean(mpcPath) &&
    MPC_SPEC_PATHS[contractVersion].some((filename) => path === `${root}/${filename}`)
  )
}

export interface ValidatedMpcSpecDesign {
  index: number
  design: Record<string, unknown>
  coreTemplate: Record<string, unknown>
  ioPins: Record<string, unknown>
  pins: Record<string, unknown>[]
  declaredPinCount: number | null
}

export interface ValidatedMpcSpec {
  contractVersion?: MpcContractVersion
  source: Record<string, unknown>
  designs: ValidatedMpcSpecDesign[]
}

export function validateMpcManifest(
  spec: unknown,
  contractVersion?: MpcContractVersion,
): ValidatedMpcSpec {
  return validateMpcSpec(spec, contractVersion)
}

export function validateMpcSpec(
  spec: unknown,
  contractVersion: MpcContractVersion = 'legacy_spec_v0',
): ValidatedMpcSpec {
  if (contractVersion === 'mpc66_v1') return validateMpc66Manifest(spec)

  const source = recordValue(spec)
  if (!source || !Array.isArray(source.designs)) {
    throw new Error('MPC spec must contain a designs array.')
  }

  const declaredDesignCount = optionalNonNegativeInteger(source.number)
  if (source.number !== undefined && declaredDesignCount === null) {
    throw new Error('MPC spec number must be a non-negative integer.')
  }
  if (declaredDesignCount !== null && declaredDesignCount !== source.designs.length) {
    throw new Error('MPC spec number must match designs.length.')
  }

  const designs = source.designs.flatMap((value, index) => {
    const design = recordValue(value)
    if (!design) return []
    const coreTemplate = recordValue(design.core_template)
    if (!coreTemplate) return []

    const ioPins = recordValue(design.io_pins) ?? {}
    const pins = recordList(ioPins.list)
    const declaredPinCount = optionalNonNegativeInteger(ioPins.number)
    if (ioPins.number !== undefined && declaredPinCount === null) {
      throw new Error(
        `MPC design ${index + 1} io_pins.number must be a non-negative integer.`,
      )
    }
    if (declaredPinCount !== null && declaredPinCount !== pins.length) {
      throw new Error(
        `MPC design ${index + 1} io_pins.number must match io_pins.list.length.`,
      )
    }

    return [{ index, design, coreTemplate, ioPins, pins, declaredPinCount }]
  })

  if (designs.length === 0) {
    throw new Error('MPC spec has no design with a core_template object.')
  }

  return { source, designs }
}

export function validateMpc66Manifest(spec: unknown): ValidatedMpcSpec {
  const source = recordValue(spec)
  const rtl = recordValue(source?.rtl)
  if (
    !source ||
    !rtl ||
    !Array.isArray(rtl.sources) ||
    rtl.sources.length === 0 ||
    rtl.sources.some((path: unknown) => typeof path !== 'string' || !path.trim())
  ) {
    throw new Error('MPC macro manifest rtl.sources must be a non-empty array of paths.')
  }

  const { top, describe } = source
  if (top !== undefined && (typeof top !== 'string' || !/^[a-zA-Z_][\w$]*$/.test(top))) {
    throw new Error('MPC macro manifest top must be a Verilog module identifier.')
  }
  if (describe !== undefined && typeof describe !== 'string') {
    throw new Error('MPC macro manifest describe must be a string.')
  }

  const coreTemplate = { interface: MPC66_V1_INTERFACE, ports: MPC66_V1_PORTS, rtl }
  const design = {
    design_name: top || 'MacroTop',
    ...(describe !== undefined ? { describe } : {}),
    core_template: coreTemplate,
  }
  return {
    contractVersion: 'mpc66_v1',
    source,
    designs: [
      { index: 0, design, coreTemplate, ioPins: {}, pins: [], declaredPinCount: null },
    ],
  }
}

function recordList(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const record = recordValue(item)
        return record ? [record] : []
      })
    : []
}

function recordValue(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function optionalNonNegativeInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : null
}
