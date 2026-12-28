import { checkOutcome, type reviewChecks } from './frontendSections'
import { record, text } from './reviewMeasurements'

type Check = (typeof reviewChecks)[number][0]
type Prerequisite = 'yosys_precheck' | 'mapping'
const labels = { yosys_precheck: 'Yosys precheck', mapping: 'Mapping & area' }

// A failed check alone does not prove that another check depends on its
// failure. In particular, missing SDC, absent tools and opt-outs are separate.
export function reviewDependencies(scope: Record<string, unknown> | undefined) {
  const checks = record(scope?.checks)
  const native = (id: Check) => text(record(checks?.[id])?.status)
  const reason = (id: Check) => text(record(checks?.[id])?.reason)
  const outcome = (id: Check) => checkOutcome(scope, id)
  function incomplete(id: Prerequisite) {
    return (
      !['success', 'complete', 'disabled', 'not_requested'].includes(native(id)) &&
      ['skipped', 'timeout', 'failed', 'partial', 'unavailable'].includes(outcome(id))
    )
  }

  function direct(id: Check): Prerequisite | undefined {
    if (
      !['failed', 'skipped'].includes(outcome(id)) ||
      ['disabled', 'not_requested'].includes(native(id))
    )
      return
    const note = reason(id)
    if (incomplete('yosys_precheck')) {
      if (
        id === 'mapping' &&
        /^mapping requires a successful Yosys precheck\b/i.test(note)
      )
        return 'yosys_precheck'
      if (
        (id === 'clockcross' || id === 'rtl_buddy_cdc') &&
        /^Yosys precheck\s*:/i.test(note)
      )
        return 'yosys_precheck'
    }
    const needsMap = id === 'timing' || id === 'power' || id === 'equivalence'
    if (
      needsMap &&
      incomplete('mapping') &&
      /^review\.\w+ requires .*\bmapping\b/i.test(note)
    )
      return 'mapping'

    // Selected checks may carry only a structured blocker and a skipped target.
    if (scope?.target === id && outcome(id) === 'skipped' && !note) {
      if (scope.blocked_by === 'mapping' && needsMap && incomplete('mapping'))
        return 'mapping'
      if (
        scope.blocked_by === 'yosys_precheck' &&
        id !== 'yosys_precheck' &&
        incomplete('yosys_precheck')
      )
        return 'yosys_precheck'
    }
  }

  return (id: Check) => {
    const prerequisite = direct(id)
    if (!prerequisite) return
    const cause = direct(prerequisite) ?? prerequisite
    return {
      cause,
      label: labels[cause],
      reason: reason(cause),
      note:
        'Blocked by ' +
        labels[prerequisite] +
        (cause !== prerequisite ? ' · ' + labels[cause] + ' required first' : ''),
    }
  }
}
