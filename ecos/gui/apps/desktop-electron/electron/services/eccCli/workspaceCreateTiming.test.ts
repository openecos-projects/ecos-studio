import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { inspectExistingProjectTiming } from './workspaceCreateTiming'

const TEMPLATE = 'timing_constraints_template.tcl'
const TEMPLATE_CONFIG = `[design]\nsdc = '${TEMPLATE}'\n`
const DEFAULT_TEMPLATE = `
# ECC timing inputs
primary_clocks = '''
# Clock settings
create_clock -name CLK_clk -period 10 [get_ports clk]

'''
generated_clocks = '''
  # create_generated_clock -name CLK_div2 -divide_by 2
'''
clock_groups = ''
io_constraints = ''
timing_exceptions = ''
`

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ecos-create-timing-'))
})
afterEach(async () => {
  await rm(root, { recursive: true, force: true })
})

describe('existing Project timing inspection', () => {
  it('handles a missing ecc.toml', async () => {
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('absent')
  })

  it.each(['[flow]\npreset = "rtl2gds"', '[design]\ntop = "demo"', '[design]\nsdc = ""'])(
    'detects an absent timing input in %j',
    async (config) => {
      await writeFile(join(root, 'ecc.toml'), config)
      await expect(inspectExistingProjectTiming(root)).resolves.toBe('absent')
    },
  )

  it.each(['constraints/top.sdc', `./${TEMPLATE}`])(
    'preserves the path %j',
    async (sdc) => {
      await writeFile(join(root, 'ecc.toml'), `[design]\nsdc = '${sdc}'\n`)
      await writeFile(join(root, TEMPLATE), DEFAULT_TEMPLATE)
      await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
    },
  )

  it('recognizes the default command with blank lines and comments', async () => {
    await writeFile(join(root, 'ecc.toml'), TEMPLATE_CONFIG)
    await writeFile(join(root, TEMPLATE), DEFAULT_TEMPLATE)
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('placeholder')
  })

  it.each([
    ['primary clock period', '-period 10', '-period 20'],
    ['primary clock port', '[get_ports clk]', '[get_ports other_clk]'],
    [
      'continued comment before the primary clock',
      '# Clock settings',
      '# Clock settings \\',
    ],
    ['non-whitespace before the primary clock', 'create_clock', '\uFEFFcreate_clock'],
    [
      'second primary clock',
      '# Clock settings',
      'create_clock -period 25 [get_ports aux]',
    ],
    ['generated clock', '# create_generated_clock', 'create_generated_clock'],
    [
      'clock groups',
      "clock_groups = ''",
      "clock_groups = 'set_clock_groups -asynchronous'",
    ],
    ['IO constraints', "io_constraints = ''", "io_constraints = 'set_input_delay 0.1'"],
    [
      'timing exceptions',
      "timing_exceptions = ''",
      "timing_exceptions = 'set_false_path'",
    ],
    ['extra field', "timing_exceptions = ''", "timing_exceptions = ''\nextra = ''"],
    ['missing field', "timing_exceptions = ''", ''],
    ['non-string field', "timing_exceptions = ''", 'timing_exceptions = false'],
    ['malformed TOML', "timing_exceptions = ''", 'timing_exceptions ='],
  ])('preserves a template with %s', async (_label, oldValue, newValue) => {
    await writeFile(join(root, 'ecc.toml'), TEMPLATE_CONFIG)
    await writeFile(join(root, TEMPLATE), DEFAULT_TEMPLATE.replace(oldValue, newValue))
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })

  it('preserves the reference if the template is missing', async () => {
    await writeFile(join(root, 'ecc.toml'), TEMPLATE_CONFIG)
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })

  it.each(['ecc.toml', TEMPLATE])('preserves timing if %s is a symlink', async (name) => {
    const path = join(root, name)
    const target = join(root, 'target')
    await writeFile(join(root, 'ecc.toml'), TEMPLATE_CONFIG)
    await writeFile(join(root, TEMPLATE), DEFAULT_TEMPLATE)
    await writeFile(target, name === TEMPLATE ? DEFAULT_TEMPLATE : TEMPLATE_CONFIG)
    await rm(path)
    await symlink(target, path)
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })

  it('preserves timing if the template is a directory', async () => {
    await writeFile(join(root, 'ecc.toml'), TEMPLATE_CONFIG)
    await mkdir(join(root, TEMPLATE))
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })

  it.each(['ecc.toml', TEMPLATE])('preserves timing if %s is oversized', async (name) => {
    const padding = `\n# ${' '.repeat(1024 * 1024)}`
    await writeFile(
      join(root, 'ecc.toml'),
      TEMPLATE_CONFIG + (name === 'ecc.toml' ? padding : ''),
    )
    await writeFile(
      join(root, TEMPLATE),
      DEFAULT_TEMPLATE + (name === TEMPLATE ? padding : ''),
    )
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })

  it('preserves timing if ecc.toml cannot be parsed', async () => {
    await writeFile(join(root, 'ecc.toml'), '[design]\nsdc =')
    await expect(inspectExistingProjectTiming(root)).resolves.toBe('preserve')
  })
})
