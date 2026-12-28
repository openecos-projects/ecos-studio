import { frontendSdcText, type FrontendSdc } from '@ecos-studio/shared'

interface Port {
  name: string
  direction: string
  width: number
  bit?: number
}
interface Module {
  attributes?: { top?: string }
  ports: Record<string, { direction: string; bits: number[] }>
  cells?: Record<string, { connections?: { CLK?: number[] } }>
}
export interface ClockDesign {
  top: string
  ports: Port[]
  candidates: string[]
  clock: string
  frequencyMHz: number | undefined
  source: 'netlist' | 'contract' | 'rtl'
}
const clockName = /(^|_)(clk|clock)(_|\d|$)/i

export function clockDesign(
  parameters: Record<string, unknown>,
  netlist: { modules: Record<string, Module> } | null,
  rtl?: { top: string; ports: Port[] },
): ClockDesign | null {
  const cpu = parameters.frontend_design_kind === 'cpu_core'
  const expected = cpu ? parameters.required_cpu_top_module : parameters['Top module']
  const modules = Object.entries(netlist?.modules ?? {})
  const selected =
    modules.find(([, mod]) => Number(mod.attributes?.top) === 1) ??
    (modules.length === 1 ? modules[0] : undefined)
  let ports: Port[]
  const connected = new Set<number>()
  if (rtl) {
    if (cpu || !rtl.top || rtl.top !== expected || !Array.isArray(rtl.ports)) return null
    ports = rtl.ports
  } else if (selected) {
    const [name, mod] = selected
    if (expected && expected !== name) return null
    ports = Object.entries(mod.ports).map(([name, p]) => ({
      name,
      direction: p.direction,
      width: p.bits.length,
      bit: p.bits[0],
    }))
    for (const cell of Object.values(mod.cells ?? {})) {
      const bit = cell.connections?.CLK?.[0]
      if (typeof bit === 'number') connected.add(bit)
    }
  } else if (cpu && Array.isArray(parameters.required_cpu_top_port_contract)) {
    ports = parameters.required_cpu_top_port_contract
  } else return null
  if (
    !ports.length ||
    !ports.every(
      (p) =>
        p &&
        typeof p.name === 'string' &&
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(p.name) &&
        ['input', 'output', 'inout'].includes(p.direction) &&
        Number.isSafeInteger(p.width) &&
        p.width > 0,
    ) ||
    new Set(ports.map((p) => p.name)).size !== ports.length
  )
    return null
  const scalar = ports.filter((p) => p.direction === 'input' && p.width === 1)
  const wired = scalar.filter((p) => p.bit !== undefined && connected.has(p.bit))
  // A source declaration alone cannot establish which input drives sequential logic.
  const candidates = (
    wired.length
      ? wired
      : scalar.filter(
          (p) => p.name === parameters.Clock || (!rtl && clockName.test(p.name)),
        )
  ).map((p) => p.name)
  const frequencyMHz = Number(parameters['Frequency max [MHz]'])
  return {
    top: String(rtl?.top ?? selected?.[0] ?? expected ?? ''),
    ports,
    candidates,
    clock: candidates.length === 1 ? candidates[0] : '',
    frequencyMHz:
      Number.isFinite(frequencyMHz) && frequencyMHz > 0 ? frequencyMHz : undefined,
    source: rtl ? 'rtl' : selected ? 'netlist' : 'contract',
  }
}

export function inputTargets(design: ClockDesign, clock: string) {
  return design.ports
    .filter((p) => p.direction === 'input' && p.name !== clock)
    .map((p) => p.name + (p.width > 1 ? '*' : ''))
}

// Only recognize files emitted by this editor. Never evaluate user-provided Tcl.
export function savedSdc(text: string, design: ClockDesign): FrontendSdc | undefined {
  const frequencyMHz = Number(/^# ECOS Studio RTL Review ([\d.]+) MHz/m.exec(text)?.[1])
  const clock = /^create_clock .*\[get_ports (\w+)\]$/m.exec(text)?.[1]
  if (!clock || !frequencyMHz) return
  const inputs = inputTargets(design, clock)
  const inputDelayNs = inputs.length
    ? Number(/^set_input_delay ([-\d.]+) /m.exec(text)?.[1])
    : 0
  const outputDelayNs = Number(/^set_output_delay ([-\d.]+) /m.exec(text)?.[1])
  if (!Number.isFinite(inputDelayNs) || !Number.isFinite(outputDelayNs)) return
  const spec = { clock, frequencyMHz, inputDelayNs, outputDelayNs, inputs }
  if (frontendSdcText(spec) === text) return spec
}
