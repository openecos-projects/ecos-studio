import { describe, expect, it } from 'vitest'
import { validateConcurrencySteps } from './concurrencySteps'

const steps = ['preplace', 'placement', 'diff_sizing', 'routing', 'filler', 'harden']

describe('validateConcurrencySteps', () => {
  it('allows overlap before the PR endpoint', () => {
    expect(() => validateConcurrencySteps(steps, 'preplace', 'diff_sizing')).not.toThrow()
  })

  it('defaults to the final step for a full flow', () => {
    expect(() => validateConcurrencySteps(steps, 'filler')).not.toThrow()
  })

  it('allows an immediate start', () => {
    expect(() => validateConcurrencySteps(steps, undefined, 'placement')).not.toThrow()
    expect(() => validateConcurrencySteps(steps)).not.toThrow()
  })

  it.each([
    ['placement', 'placement'],
    ['routing', 'diff_sizing'],
    ['harden', undefined],
  ])('rejects a start after %s with endpoint %s', (start, end) => {
    expect(() => validateConcurrencySteps(steps, start, end)).toThrow(/must precede/)
  })

  it('rejects an unknown start step', () => {
    expect(() => validateConcurrencySteps(steps, 'missing')).toThrow(
      'Unknown concurrency start step: missing',
    )
  })

  it('checks the endpoint even for an immediate start', () => {
    expect(() => validateConcurrencySteps(steps, undefined, 'missing')).toThrow(
      'Unknown concurrency end step: missing',
    )
  })

  it('rejects an empty flow', () => {
    expect(() => validateConcurrencySteps([])).toThrow(/No persisted flow steps/)
  })
})
