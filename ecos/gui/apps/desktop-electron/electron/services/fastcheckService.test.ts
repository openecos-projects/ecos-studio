import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { runFastcheck, parseLintStderr, parseSlangJson } from './fastcheckService'
it('reads slang JSON and verilator text locations', () => {
  expect(
    parseSlangJson(
      '[{"location":"top.sv:3:2","severity":"error","message":"syntax"}]',
    )[0],
  ).toMatchObject({ line: 3, column: 2, engine: 'slang', message: 'syntax' })
  expect(
    parseLintStderr('verilator', '%Warning-WIDTH: top.sv:4:7: width mismatch')[0],
  ).toMatchObject({ path: 'top.sv', line: 4, column: 7, severity: 'warning' })
})
const suite = join(homedir(), '.local/share/ecc/tools/oss-cad-suite/20261014')
it.skipIf(!existsSync(join(suite, 'bin')))(
  'checks invalid staged RTL with both installed binaries and preserves the original',
  async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'rtl-test-'))
    const content = 'module top; endmodule\n'
    try {
      await writeFile(join(projectRoot, 'top.sv'), content)
      const result = await runFastcheck(
        {
          projectRoot,
          overrides: [{ path: 'top.sv', content: 'module top; bad!; endmodule' }],
          top: 'top',
        },
        { ...process.env, CHIPCOMPILER_OSS_CAD_DIR: suite },
      )
      expect(result.engines.map((e) => [e.available, e.passed])).toEqual([
        [true, false],
        [true, false],
      ])
      expect(result.diagnostics.map((d) => d.engine)).toEqual(
        expect.arrayContaining(['slang', 'verilator']),
      )
      expect(await readFile(join(projectRoot, 'top.sv'), 'utf8')).toBe(content)
    } finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  },
  60000,
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return { ...fs, access: vi.fn(fs.access) }
})
it('returns an unavailable check when neither local engine exists', async () => {
  vi.mocked(access).mockRejectedValue(Error('missing'))
  try {
    expect(await runFastcheck({ projectRoot: '/unneeded', overrides: [] })).toMatchObject(
      { available: false, fallbackUsed: true, diagnostics: [] },
    )
  } finally {
    vi.mocked(access).mockReset()
  }
})

it.skipIf(!existsSync(join(suite, 'bin')))(
  'keeps legacy Verilator pragmas and width warnings advisory',
  async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'rtl-advisory-'))
    try {
      const content =
        'module top(input [3:0] a, output y); /*verilator -xinit: zeros*/\nassign y = a;\nendmodule\n'
      await writeFile(join(projectRoot, 'top.v'), content)
      const result = await runFastcheck(
        { projectRoot, overrides: [{ path: 'top.v', content }], top: 'top' },
        { ...process.env, CHIPCOMPILER_OSS_CAD_DIR: suite },
      )
      expect(result.engines).toContainEqual(
        expect.objectContaining({
          engine: 'verilator',
          available: true,
          passed: true,
        }),
      )
    } finally {
      await rm(projectRoot, { recursive: true, force: true })
    }
  },
  60000,
)
