import { it, expect } from 'vitest'
import {
  ecosupSuiteForResourceId,
  isEcosupManagedResourceId,
} from './resourceManagementPolicy'

it.each([
  ['backend', ['ecc', 'yosys', 'ecc-placeopt', 'kepler-formal']],
  ['agent', ['ecos-agent', 'ecc-fe', 'slang', 'verilator']],
  [
    'cpu-sim',
    [
      'riscv-toolchain',
      'ecc-fe-cpu-rtl',
      'ecc-fe-soc-ysyx-am',
      'ecc-fe-difftest-ref',
      'ecc-fe-examples',
    ],
  ],
] as const)('maps the %s suite', (suite, tools) => {
  for (const tool of tools) expect(ecosupSuiteForResourceId('tool:' + tool)).toBe(suite)
})

it('reserves managed ICS55 and keeps local references and unrelated resources available', () => {
  for (const id of ['pdk:ics55', 'pdk:ics55:managed:2'])
    expect(ecosupSuiteForResourceId(id)).toBe('pdk')
  for (const id of [
    'pdk:ics55:local:123',
    'tool:surfer',
    'mpc:ecc',
    'tool:toString',
    'tool:__proto__',
    'pdk:ics550',
    'ecc',
  ])
    expect(isEcosupManagedResourceId(id)).toBe(false)
})
