import { afterEach, expect, it, vi } from 'vitest'
import { effectScope, ref } from 'vue'
import {
  clockConstraintCandidates,
  inspectClockConstraint,
  reciprocalClockValue,
} from './clockInspector'
import { useClockInspector } from './useClockInspector'

afterEach(() => vi.unstubAllGlobals())

const projectRoot = '/projects/gcd_demo'
const clockContent = 'create_clock -period 8 [get_ports clk]'

it('reads the configured constraint through project Sources with an explicit project root', async () => {
  const relativePath = 'constraints/custom.tcl'
  const readFile = vi.fn().mockResolvedValue({ content: clockContent })
  const listFiles = vi.fn()
  const readOptionalProjectTextFile = vi.fn()
  vi.stubGlobal('window', {
    ecosDesktop: {
      studioSources: { readFile, listFiles },
      workspace: { readOptionalProjectTextFile },
    },
  })

  const scope = effectScope()
  const inspector = scope.run(() =>
    useClockInspector(ref(projectRoot), ref(`${projectRoot}/${relativePath}`)),
  )!
  try {
    inspector.visible.value = true
    await vi.waitFor(() =>
      expect(inspector.constraint.value).toEqual({ file: relativePath, periodNs: 8 }),
    )
    expect(readFile).toHaveBeenCalledExactlyOnceWith(projectRoot, relativePath)
    expect(listFiles).not.toHaveBeenCalled()
    expect(readOptionalProjectTextFile).not.toHaveBeenCalled()
  } finally {
    scope.stop()
  }
})

it('uses project Sources for discovered and fallback candidates after a configured read fails', async () => {
  const readOptionalProjectTextFile = vi.fn()
  const listFiles = vi
    .fn()
    .mockResolvedValueOnce({
      files: [{ relativePath: 'timing/custom.sdc', name: 'custom.sdc' }],
    })
    .mockResolvedValueOnce({ files: [] })
  const readFile = vi.fn(async (_root: string, file: string) => {
    if (file === 'timing/custom.sdc' || file === 'design.sdc')
      return { content: clockContent }
    throw new Error('File unavailable')
  })
  vi.stubGlobal('window', {
    ecosDesktop: {
      studioSources: { readFile, listFiles },
      workspace: { readOptionalProjectTextFile },
    },
  })

  const scope = effectScope()
  const configured = ref<string | undefined>('missing.sdc')
  const inspector = scope.run(() => useClockInspector(ref(projectRoot), configured))!
  try {
    inspector.visible.value = true
    await vi.waitFor(() =>
      expect(inspector.constraint.value).toEqual({
        file: 'timing/custom.sdc',
        periodNs: 8,
      }),
    )
    configured.value = undefined
    await vi.waitFor(() =>
      expect(inspector.constraint.value).toEqual({ file: 'design.sdc', periodNs: 8 }),
    )
    expect(listFiles.mock.calls).toEqual([[projectRoot], [projectRoot]])
    expect(readFile.mock.calls).toEqual([
      [projectRoot, 'missing.sdc'],
      [projectRoot, 'timing/custom.sdc'],
      [projectRoot, 'design.sdc'],
      [projectRoot, 'timing_constraints_template.tcl'],
    ])
    expect(readOptionalProjectTextFile).not.toHaveBeenCalled()
  } finally {
    scope.stop()
  }
})

it('uses the legacy workspace reader when project Sources is unavailable', async () => {
  const readOptionalProjectTextFile = vi.fn().mockResolvedValue(clockContent)
  vi.stubGlobal('window', { ecosDesktop: { workspace: { readOptionalProjectTextFile } } })
  const scope = effectScope()
  const inspector = scope.run(() =>
    useClockInspector(ref(projectRoot), ref('design.sdc')),
  )!
  try {
    inspector.visible.value = true
    await vi.waitFor(() =>
      expect(inspector.constraint.value).toEqual({ file: 'design.sdc', periodNs: 8 }),
    )
    expect(readOptionalProjectTextFile).toHaveBeenCalledExactlyOnceWith(
      `${projectRoot}/design.sdc`,
    )
  } finally {
    scope.stop()
  }
})

it('converts frequency to period and period to frequency', () => {
  expect(reciprocalClockValue(100)).toBe(10)
  expect(reciprocalClockValue(10)).toBe(100)
  expect(reciprocalClockValue(125)).toBe(8)
})

it.each([null, undefined, 0, -5, NaN, Infinity, Number.MIN_VALUE])(
  'rejects an invalid clock value (%s)',
  (value) => expect(reciprocalClockValue(value)).toBeNull(),
)

it('checks the configured timing file before fallback SDC and template files', () => {
  expect(clockConstraintCandidates(' constraints/custom.tcl ')).toEqual([
    'constraints/custom.tcl',
    'design.sdc',
    'timing_constraints_template.tcl',
  ])
  expect(clockConstraintCandidates('design.sdc')).toHaveLength(2)
  expect(inspectClockConstraint([{ file: 'design.sdc', content: null }])).toBeNull()
  expect(inspectClockConstraint([{ file: 'design.sdc', content: '' }])).toEqual({
    file: 'design.sdc',
    periodNs: null,
  })
})

it('uses the first active primary clock in a timing template', () => {
  const file = 'timing_constraints_template.tcl'
  expect(
    inspectClockConstraint([
      { file: 'design.sdc', content: null },
      {
        file,
        content: [
          'create_clock -period 20 [get_ports other]',
          "primary_clocks = '''",
          '# create_clock -period 4 [get_ports inactive]',
          'create_clock -name main \\',
          '  -period {8} [get_ports clk]',
          'create_clock -period 12 [get_ports aux]',
          "'''",
        ].join('\n'),
      },
    ]),
  ).toEqual({ file, periodNs: 8 })
})

it('recognizes literal SDC periods and leaves Tcl expressions unevaluated', () => {
  const file = 'design.sdc'
  expect(
    inspectClockConstraint([
      { file, content: 'create_clock -period 1e1 [get_ports clk]' },
    ]),
  ).toEqual({ file, periodNs: 10 })
  expect(
    inspectClockConstraint([
      { file, content: 'create_clock -period $period [get_ports clk]' },
    ]),
  ).toEqual({ file, periodNs: null })
})
