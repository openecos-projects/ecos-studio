import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { scanRtlDirectory } from './rtlDirectoryScanner'

describe('scanRtlDirectory', () => {
  let tempRoot = ''

  afterEach(async () => {
    if (tempRoot) {
      await rm(tempRoot, { recursive: true, force: true })
      tempRoot = ''
    }
  })

  it('recursively collects RTL files and skips ignored directories', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'rtl-scan-'))
    await mkdir(join(tempRoot, 'src', 'core'), { recursive: true })
    await mkdir(join(tempRoot, 'node_modules', 'ignored'), { recursive: true })
    await writeFile(join(tempRoot, 'src', 'top.v'), 'module top(); endmodule\n')
    await writeFile(join(tempRoot, 'src', 'top_gzip.v.gz'), 'compressed-placeholder\n')
    await writeFile(join(tempRoot, 'src', 'core', 'alu.sv'), 'module alu(); endmodule\n')
    await writeFile(
      join(tempRoot, 'src', 'core', 'pkg.vhdl.gz'),
      'compressed-placeholder\n',
    )
    await writeFile(join(tempRoot, 'src', 'readme.txt'), 'ignore me\n')
    await writeFile(join(tempRoot, 'src', 'readme.txt.gz'), 'ignore me too\n')
    await writeFile(
      join(tempRoot, 'node_modules', 'ignored', 'bad.v'),
      'module bad(); endmodule\n',
    )

    const scanned = await scanRtlDirectory(tempRoot)

    expect(scanned.rootPath).toBe(tempRoot)
    expect(scanned.files).toEqual([
      join(tempRoot, 'src', 'core', 'alu.sv'),
      join(tempRoot, 'src', 'core', 'pkg.vhdl.gz'),
      join(tempRoot, 'src', 'top_gzip.v.gz'),
      join(tempRoot, 'src', 'top.v'),
    ])
  })
  it('limits frontend imports to RTL and headers without following links or build output', async () => {
    tempRoot = await mkdtemp(join(tmpdir(), 'frontend-import-'))
    for (const name of ['.ecc-fe', 'build', 'archive', 'runs', 'src']) {
      await mkdir(join(tempRoot, name))
      await writeFile(join(tempRoot, name, 'top.sv'), '')
    }
    for (const name of ['defs.svh', 'flags.vh', 'cpu.vhdl', 'data.f', 'top.v.gz'])
      await writeFile(join(tempRoot, name), '')
    await symlink(tempRoot, join(tempRoot, 'loop'))
    await symlink(join(tempRoot, 'defs.svh'), join(tempRoot, 'alias.svh'))
    const scanned = await scanRtlDirectory(tempRoot, 'frontend')
    expect(scanned.files).toEqual(
      ['defs.svh', 'flags.vh', 'src/top.sv'].map((name) => join(tempRoot, name)),
    )
  })
})
