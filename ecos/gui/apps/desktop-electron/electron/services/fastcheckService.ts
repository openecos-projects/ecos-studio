import { fastcheckInputs } from './fastcheckInputs'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import {
  access,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import type {
  FastcheckDiagnostic,
  FastcheckEngine,
  FastcheckResult,
  WorkspaceFastcheckRequest,
} from '@ecos-studio/shared'
import { containedFile, checkRtlPath } from './rtlPatch'
const execute = promisify(execFile)

export async function discoverRtlTool(
  tool: FastcheckEngine | 'iverilog' | 'vvp',
  env: NodeJS.ProcessEnv,
) {
  const suite = join(homedir(), '.local/share/ecc/tools/oss-cad-suite')
  const versions = (await readdir(suite).catch(() => [])).sort().reverse()
  const candidates = [
    join('/opt/ecos/fastcheck', tool, 'bin', tool),
    join('/opt/ecos/fastcheck', tool, tool),
    ...(env.CHIPCOMPILER_OSS_CAD_DIR
      ? [join(env.CHIPCOMPILER_OSS_CAD_DIR, 'bin', tool)]
      : []),
    ...versions.map((v) => join(suite, v, 'bin', tool)),
    ...(env.PATH ?? '')
      .split(delimiter)
      .filter((p) => isAbsolute(p))
      .map((p) => join(p, tool)),
  ]
  for (const candidate of candidates)
    if (
      await access(candidate, constants.X_OK).then(
        () => true,
        () => false,
      )
    )
      return candidate
  return null
}
function location(text: string) {
  const m = /^(.*?):(\d+):(\d+)$/.exec(text)
  return m ? { path: m[1], line: Number(m[2]), column: Number(m[3]) } : {}
}
export function parseSlangJson(text: string): FastcheckDiagnostic[] {
  const values: unknown = JSON.parse(text)
  if (!Array.isArray(values)) throw Error('Invalid slang diagnostics')
  return values.map((d) => ({
    engine: 'slang',
    severity:
      d.severity === 'warning' ? 'warning' : d.severity === 'note' ? 'note' : 'error',
    message: String(d.message),
    ...location(String(d.location)),
  }))
}
export function parseLintStderr(
  engine: FastcheckEngine,
  text: string,
): FastcheckDiagnostic[] {
  const diagnostics: FastcheckDiagnostic[] = []
  for (const line of text.split(/\r?\n/)) {
    const m =
      engine === 'verilator'
        ? /^%(Error|Warning)(?:-[\w-]+)?: (.*?:\d+:\d+): (.*)/i.exec(line)
        : null
    if (m)
      diagnostics.push({
        engine,
        severity: m[1]!.toLowerCase() === 'error' ? 'error' : 'warning',
        ...location(m[2]!),
        message: m[3]!,
      })
    const s =
      engine === 'slang' ? /^(.*?:\d+:\d+): (error|warning|note): (.*)/.exec(line) : null
    if (s)
      diagnostics.push({
        engine,
        severity: s[2] as FastcheckDiagnostic['severity'],
        ...location(s[1]!),
        message: s[3]!,
      })
  }
  return diagnostics
}
export async function runFastcheck(
  input: WorkspaceFastcheckRequest,
  env = process.env,
): Promise<FastcheckResult> {
  const tools = await Promise.all(
    (['slang', 'verilator'] as const).map(async (engine) => ({
      engine,
      bin: await discoverRtlTool(engine, env),
    })),
  )
  const engines = tools.map(({ engine, bin }) => ({
    engine,
    available: Boolean(bin),
    passed: false,
  }))
  if (engines.every((e) => !e.available))
    return {
      available: false,
      fallbackUsed: true,
      passed: false,
      engines,
      diagnostics: [],
    }
  const dir = await mkdtemp(join(tmpdir(), 'ecos-fastcheck-'))
  try {
    const overrides = new Map(input.overrides.map((o) => [o.path, o.content]))
    const { staged, units, includes, top } = await fastcheckInputs(input)
    const files = units.map((p) => './' + p)
    for (const path of staged) {
      checkRtlPath(path)
      const source = await containedFile(input.projectRoot, path)
      const dest = join(dir, path)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, overrides.get(path) ?? (await readFile(source)))
    }
    if (!files.length) throw Error('Fastcheck requires RTL input')
    if (top && !/^[a-zA-Z_][\w$]*$/.test(top)) throw Error('Invalid top module')
    const diagnostics: FastcheckDiagnostic[] = []
    for (const [index, { engine, bin }] of tools.entries()) {
      const status = engines[index]!
      if (!bin) continue
      const json = join(dir, 'diagnostics.json')
      const args =
        engine === 'slang'
          ? ['--lint-only', '--error-limit', '50', '--diag-json', json]
          : [
              '--lint-only',
              '--no-timing',
              '-Wno-DECLFILENAME',
              '-Wno-BADVLTPRAGMA',
              '-Wno-fatal',
            ]
      args.push(...[...includes].map((d) => '-I./' + d))
      if (top) args.push(engine === 'slang' ? '--top' : '--top-module', top)
      let stderr = ''
      try {
        const result = await execute(bin, [...args, ...files], {
          cwd: dir,
          env,
          timeout: 30000,
          maxBuffer: 2 ** 20,
        })
        stderr = result.stderr
        status.passed = true
      } catch (e) {
        const error = e as { stderr?: string; message: string }
        stderr = error.stderr || error.message
      }
      let parsed = parseLintStderr(engine, stderr)
      if (engine === 'slang') {
        try {
          parsed = parseSlangJson(await readFile(json, 'utf8'))
        } catch {
          /* use text diagnostics */
        }
      }
      if (!status.passed && !parsed.length)
        parsed.push({
          engine,
          severity: 'error',
          message: stderr.trim().slice(0, 2048) || 'Lint failed',
        })
      diagnostics.push(...parsed.slice(0, 100))
    }
    return {
      engines,
      diagnostics,
      available: true,
      fallbackUsed: false,
      passed: engines.every((e) => !e.available || e.passed),
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}
