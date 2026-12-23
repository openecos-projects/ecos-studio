import { afterEach, describe, expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { prepareDesignProject, prepareGcdProject } from './design'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((root) => rm(root, { recursive: true })))
})

describe('E2E design preparation', () => {
  it('uses step-scoped placement parameters for the default GCD fixture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-e2e-gcd-'))
    temporaryRoots.push(root)

    const design = await prepareGcdProject(join(root, 'work'))

    expect(design.parameters).toEqual({
      'floorplan.core_util': 0.6,
      'cts.max_fanout': 20,
      'placement:place.target_density': 0.2,
    })
  })

  it('keeps the CI case directory separate from RTL design and top module names', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-e2e-design-'))
    temporaryRoots.push(root)
    const designDir = join(root, 'design-case')
    await mkdir(designDir)
    await writeFile(join(designDir, 'core.v'), 'module rtl_top; endmodule\n')
    await writeFile(
      join(designDir, 'ecc.toml'),
      [
        '[design]',
        'name = "design-label"',
        'top = "rtl_top"',
        'rtl = ["core.v"]',
        'clock_port = "clock"',
        'frequency_mhz = 50',
        '[params.floorplan]',
        'core_util = 0.35',
      ].join('\n'),
    )
    const workRoot = join(root, 'work')
    const design = await prepareDesignProject(designDir, workRoot)
    expect(design).toMatchObject({
      name: 'design-case',
      projectRoot: join(workRoot, 'design-case'),
      designName: 'design-label',
      topModule: 'rtl_top',
      clockPort: 'clock',
      frequencyMhz: 50,
      parameters: { 'floorplan.core_util': 0.35 },
      rtlImport: { verilog: [join(workRoot, 'design-case-src', 'core.v')] },
    })
  })

  it('stages the timing file declared by a 9T case separately from RTL', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-e2e-timing-'))
    temporaryRoots.push(root)
    const designDir = join(root, 'gcd_icg')
    await mkdir(designDir)
    const timing =
      'primary_clocks = "create_clock -name clk -period 10 [get_ports clk]"\n'
    await writeFile(join(root, 'timing_inputs.tcl'), timing)
    await writeFile(join(designDir, 'gcd.v'), 'module gcd(input clk); endmodule\n')
    await writeFile(
      join(designDir, 'ecc.toml'),
      '[design]\nrtl = ["gcd.v"]\nsdc = "../timing_inputs.tcl"\n',
    )
    const work = join(root, 'work')
    const design = await prepareDesignProject(designDir, work)
    expect(design.rtlImport).toEqual({ verilog: [join(work, 'gcd_icg-src', 'gcd.v')] })
    const path = join(work, 'gcd_icg-timing.tcl')
    expect(design.inputs).toEqual([{ inputId: 'timing', role: 'sdc', path }])
    expect(await readFile(path, 'utf8')).toBe(timing)
  })
})
