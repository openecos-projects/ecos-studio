export interface FrontendSdc {
  clock: string
  frequencyMHz: number
  inputDelayNs: number
  outputDelayNs: number
  inputs: string[]
}

// Review accepts only literal single-clock SDC. Never interpolate arbitrary Tcl
// or emit exponent notation, even if the renderer supplied malformed values.
export function frontendSdcText(spec: FrontendSdc): string {
  const { clock, frequencyMHz, inputDelayNs, outputDelayNs, inputs } = spec
  if (
    typeof clock !== 'string' ||
    !/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(clock) ||
    !Array.isArray(inputs) ||
    inputs.length > 65536 ||
    !inputs.every(
      (name) =>
        typeof name === 'string' &&
        /^[a-zA-Z_][a-zA-Z0-9_]*\*?$/.test(name) &&
        !(name.endsWith('*') ? clock.startsWith(name.slice(0, -1)) : name === clock),
    )
  ) {
    throw new Error('Invalid Review SDC ports.')
  }
  if (!Number.isFinite(frequencyMHz) || frequencyMHz <= 0)
    throw new Error('Invalid clock frequency.')
  const period = Number((1000 / frequencyMHz).toFixed(9))
  if (
    period <= 0 ||
    ![period, inputDelayNs, outputDelayNs].every(
      (value) => Number.isFinite(value) && /^-?\d+(?:\.\d+)?$/.test(String(value)),
    )
  )
    throw new Error('Use finite decimal numbers for the period and delays.')
  const name = 'CLK_' + clock
  const lines = [
    '# ECOS Studio RTL Review ' + frequencyMHz + ' MHz',
    'create_clock -name ' + name + ' -period ' + period + ' [get_ports ' + clock + ']',
  ]
  if (inputs.length)
    lines.push(
      'set_input_delay ' +
        inputDelayNs +
        ' -clock ' +
        name +
        ' [get_ports {' +
        inputs.join(' ') +
        '}]',
    )
  lines.push('set_output_delay ' + outputDelayNs + ' -clock ' + name + ' [all_outputs]')
  return lines.join('\n') + '\n'
}
