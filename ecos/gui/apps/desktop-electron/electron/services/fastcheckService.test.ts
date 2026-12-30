import { access, chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runFastcheck, parseLintStderr, parseSlangJson } from './fastcheckService'

const { realAccess } = vi.hoisted(() => ({
  realAccess: { current: null as typeof access | null },
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  realAccess.current = fs.access
  return { ...fs, access: vi.fn(fs.access) }
})

const tempDirs: string[] = []

afterEach(async () => {
  if (realAccess.current) {
    vi.mocked(access).mockImplementation(realAccess.current)
  }
  await Promise.all(
    tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  )
})

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

async function createStubSuite(scripts: {
  slang?: string
  verilator?: string
}): Promise<string> {
  const suiteDir = await createTempDir('fastcheck-stub-suite-')
  const binDir = join(suiteDir, 'bin')
  await mkdir(binDir, { recursive: true })
  for (const [tool, body] of Object.entries(scripts)) {
    if (!body) continue
    const toolPath = join(binDir, tool)
    await writeFile(toolPath, `#!/bin/sh\n${body}\n`)
    await chmod(toolPath, 0o755)
  }
  // Restrict executable discovery to the stub suite so host tools do not shadow it.
  vi.mocked(access).mockImplementation(async (path, mode) => {
    const candidate = String(path)
    if (!candidate.startsWith(binDir)) {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    }
    return await realAccess.current!(path, mode)
  })
  return suiteDir
}

function isExecutable(filePath: string): boolean {
  try {
    accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

function resolveOssCadSuiteDir(): string | null {
  const envDir = process.env.CHIPCOMPILER_OSS_CAD_DIR?.trim()
  if (envDir && existsSync(join(envDir, 'bin'))) return envDir
  const toolsRoot = join(homedir(), '.local/share/ecc/tools/oss-cad-suite')
  if (!existsSync(toolsRoot)) return null
  const versions = readdirSync(toolsRoot).sort().reverse()
  for (const version of versions) {
    const candidate = join(toolsRoot, version)
    if (existsSync(join(candidate, 'bin'))) return candidate
  }
  return null
}

function hasRealTool(tool: 'slang' | 'verilator', suiteDir: string | null): boolean {
  const candidates = [
    join('/opt/ecos/fastcheck', tool, 'bin', tool),
    join('/opt/ecos/fastcheck', tool, tool),
    ...(suiteDir ? [join(suiteDir, 'bin', tool)] : []),
    ...(process.env.PATH ?? '')
      .split(delimiter)
      .filter((entry) => isAbsolute(entry))
      .map((entry) => join(entry, tool)),
  ]
  return candidates.some(isExecutable)
}

describe('fastcheckService', () => {
  it('reads slang JSON and verilator/slang text locations', () => {
    expect(
      parseSlangJson(
        '[{"location":"top.sv:3:2","severity":"error","message":"syntax"}]',
      )[0],
    ).toMatchObject({ line: 3, column: 2, engine: 'slang', message: 'syntax' })
    expect(
      parseLintStderr('verilator', '%Warning-WIDTH: top.sv:4:7: width mismatch')[0],
    ).toMatchObject({ path: 'top.sv', line: 4, column: 7, severity: 'warning' })
    expect(
      parseLintStderr('slang', 'top.sv:8:3: error: unexpected token')[0],
    ).toMatchObject({
      engine: 'slang',
      path: 'top.sv',
      line: 8,
      column: 3,
      severity: 'error',
      message: 'unexpected token',
    })
  })

  it('returns an unavailable check when neither local engine exists', async () => {
    vi.mocked(access).mockRejectedValue(Error('missing'))
    expect(await runFastcheck({ projectRoot: '/unneeded', overrides: [] })).toMatchObject(
      { available: false, fallbackUsed: true, diagnostics: [] },
    )
  })

  describe.skipIf(process.platform === 'win32')('stubbed engine execution', () => {
    it('stages overrides without modifying originals and parses JSON + stderr diagnostics', async () => {
      const projectRoot = await createTempDir('fastcheck-proj-')
      const original = 'module top; endmodule\n'
      await writeFile(join(projectRoot, 'top.sv'), original)

      const stubSuite = await createStubSuite({
        slang: [
          'json=""',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--diag-json" ]; then json="$2"; shift 2; else shift; fi',
          'done',
          'printf \'[{"location":"top.sv:1:13","severity":"error","message":"slang syntax"}]\' > "$json"',
          'exit 1',
        ].join('\n'),
        verilator: [
          'printf "%s\\n" "%Error: top.sv:1:13: verilator syntax" >&2',
          'exit 1',
        ].join('\n'),
      })

      const result = await runFastcheck(
        {
          projectRoot,
          overrides: [{ path: 'top.sv', content: 'module top; bad!; endmodule\n' }],
          top: 'top',
        },
        { CHIPCOMPILER_OSS_CAD_DIR: stubSuite, PATH: '/usr/bin:/bin' },
      )

      expect(result.available).toBe(true)
      expect(result.fallbackUsed).toBe(false)
      expect(result.passed).toBe(false)
      expect(result.engines).toEqual([
        { engine: 'slang', available: true, passed: false },
        { engine: 'verilator', available: true, passed: false },
      ])
      expect(result.diagnostics).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            engine: 'slang',
            path: 'top.sv',
            line: 1,
            column: 13,
            severity: 'error',
            message: 'slang syntax',
          }),
          expect.objectContaining({
            engine: 'verilator',
            path: 'top.sv',
            line: 1,
            column: 13,
            severity: 'error',
            message: 'verilator syntax',
          }),
        ]),
      )
      expect(await readFile(join(projectRoot, 'top.sv'), 'utf8')).toBe(original)
    })

    it('keeps advisory warnings passing and falls back to raw stderr on unstructured failures', async () => {
      const projectRoot = await createTempDir('fastcheck-advisory-stub-')
      const content = 'module top(input [3:0] a, output y); assign y = a; endmodule\n'
      await writeFile(join(projectRoot, 'top.v'), content)

      const advisorySuite = await createStubSuite({
        slang: [
          'json=""',
          'while [ "$#" -gt 0 ]; do',
          '  if [ "$1" = "--diag-json" ]; then json="$2"; shift 2; else shift; fi',
          'done',
          'printf "[]" > "$json"',
          'exit 0',
        ].join('\n'),
        verilator: [
          'printf "%s\\n" "%Warning-WIDTH: top.v:1:46: Operator ASSIGN expects 1 bits" >&2',
          'exit 0',
        ].join('\n'),
      })

      const advisory = await runFastcheck(
        { projectRoot, overrides: [{ path: 'top.v', content }], top: 'top' },
        { CHIPCOMPILER_OSS_CAD_DIR: advisorySuite, PATH: '/usr/bin:/bin' },
      )
      expect(advisory.passed).toBe(true)
      expect(advisory.engines).toEqual([
        { engine: 'slang', available: true, passed: true },
        { engine: 'verilator', available: true, passed: true },
      ])
      expect(advisory.diagnostics).toEqual([
        expect.objectContaining({
          engine: 'verilator',
          severity: 'warning',
          path: 'top.v',
          line: 1,
          column: 46,
        }),
      ])

      const fallbackSuite = await createStubSuite({
        slang: [
          'printf "%s\\n" "top.v:1:10: error: fallback stderr error" >&2',
          'exit 1',
        ].join('\n'),
        verilator: ['printf "%s\\n" "unstructured verilator crash" >&2', 'exit 1'].join(
          '\n',
        ),
      })

      const fallback = await runFastcheck(
        { projectRoot, overrides: [{ path: 'top.v', content }], top: 'top' },
        { CHIPCOMPILER_OSS_CAD_DIR: fallbackSuite, PATH: '/usr/bin:/bin' },
      )
      expect(fallback.passed).toBe(false)
      expect(fallback.diagnostics).toEqual([
        expect.objectContaining({
          engine: 'slang',
          severity: 'error',
          path: 'top.v',
          line: 1,
          column: 10,
          message: 'fallback stderr error',
        }),
        expect.objectContaining({
          engine: 'verilator',
          severity: 'error',
          message: 'unstructured verilator crash',
        }),
      ])
    })
  })

  const suite = resolveOssCadSuiteDir()
  const realEnv = suite
    ? { ...process.env, CHIPCOMPILER_OSS_CAD_DIR: suite }
    : { ...process.env }
  const hasRealVerilator = hasRealTool('verilator', suite)
  const hasBothRealEngines = hasRealTool('slang', suite) && hasRealVerilator

  it.skipIf(!hasBothRealEngines)(
    'checks invalid staged RTL with both installed binaries and preserves the original',
    async () => {
      const projectRoot = await createTempDir('rtl-test-')
      const content = 'module top; endmodule\n'
      await writeFile(join(projectRoot, 'top.sv'), content)
      const result = await runFastcheck(
        {
          projectRoot,
          overrides: [{ path: 'top.sv', content: 'module top; bad!; endmodule' }],
          top: 'top',
        },
        realEnv,
      )
      expect(result.engines.map((e) => [e.available, e.passed])).toEqual([
        [true, false],
        [true, false],
      ])
      expect(result.diagnostics.map((d) => d.engine)).toEqual(
        expect.arrayContaining(['slang', 'verilator']),
      )
      expect(await readFile(join(projectRoot, 'top.sv'), 'utf8')).toBe(content)
    },
    60000,
  )

  it.skipIf(!hasRealVerilator)(
    'keeps legacy Verilator pragmas and width warnings advisory',
    async () => {
      const projectRoot = await createTempDir('rtl-advisory-')
      const content =
        'module top(input [3:0] a, output y); /*verilator -xinit: zeros*/\nassign y = a;\nendmodule\n'
      await writeFile(join(projectRoot, 'top.v'), content)
      const result = await runFastcheck(
        { projectRoot, overrides: [{ path: 'top.v', content }], top: 'top' },
        realEnv,
      )
      expect(result.engines).toContainEqual(
        expect.objectContaining({
          engine: 'verilator',
          available: true,
          passed: true,
        }),
      )
    },
    60000,
  )
})
