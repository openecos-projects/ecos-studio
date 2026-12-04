import { describe, expect, it } from 'vitest'
import { diagnoseFailure, formatDiagnosisReport } from './failureDiagnosis'

describe('failure diagnosis', () => {
  it.each([
    [{ step: 'macroPlacement', flowGate: true }, 'flow_gate', 'open_macros'],
    [{ logs: 'ERROR: worker killed (out of memory)' }, 'oom', 'open_params'],
    [{ code: 'timeout' }, 'timeout', 'resume'],
    [{ message: 'tool subprocess exited with code 2' }, 'tool_error', 'open_logs'],
    [{ message: 'stopped unexpectedly' }, 'unknown', 'open_logs'],
  ])('classifies %j', (input, category, actionHint) => {
    expect(diagnoseFailure(input)).toMatchObject({ category, actionHint })
  })
  it('extracts actionable source coordinates and preserves the last relevant log lines', () => {
    const input = {
      step: 'Synthesis',
      logs: 'configure project\nERROR src/gcd.sv:42: syntax error\nclosing worker',
    }
    const diagnosis = diagnoseFailure(input)
    expect(diagnosis).toMatchObject({
      category: 'design_data',
      location: { file: 'src/gcd.sv', line: 42 },
      excerpt: ['ERROR src/gcd.sv:42: syntax error'],
      actionHint: 'open_config',
    })
    expect(diagnoseFailure(input).fingerprint).toBe(diagnosis.fingerprint)
    expect(diagnoseFailure({ ...input, step: 'sta' }).fingerprint).not.toBe(
      diagnosis.fingerprint,
    )
    expect(formatDiagnosisReport(diagnosis)).toContain(
      `#${diagnosis.fingerprint} · design_data`,
    )
    expect(formatDiagnosisReport(diagnosis)).toContain('src/gcd.sv:42')
  })
})
