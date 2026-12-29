import { classifySimulationOutput } from '@ecos/ai-core/rtl-studio'
import {
  cleanDiagnostic,
  sanitizeSimulationDiagnostics,
  summarizeSimulationDiagnostics,
} from './vcdSummary'
import {
  hasCompleteModule,
  stripCommentsAndStrings,
  synthesizableSystemFunctions,
} from './rtlStudioGuard'
import { redactSecrets } from '../copilot/copilotRedaction'
import { stripVTControlCharacters } from 'node:util'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  DesktopRtlStudioSimulateRequest,
  DesktopRtlStudioSimulateResult,
} from '@ecos-studio/shared'
import { discoverRtlTool } from '../fastcheckService'
import { validateDraft } from './draftFiles'
import { withRtlFiles } from './rtlChecks'

const maxWave = 8 * 1024 * 1024
const outputLimit = 64 * 1024
const unavailable: DesktopRtlStudioSimulateResult = {
  available: false,
  simulatorAvailable: false,
  passed: false,
  summary: '本机未安装 iverilog/vvp，已跳过功能仿真（未验证）',
}

// A temporary cwd alone cannot contain HDL file I/O or preprocessor includes.
// Accept only the portable simulation subset used by the editor.
export class SimulationSourceError extends Error {}

export function checkSimulationSource(content: string) {
  const source = content
    .replace(/\x60timescale\s+\d+\s*[munpf]?s\s*\/\s*\d+\s*[munpf]?s/g, '')
    .replace(/\$dumpfile\s*\(\s*"[\w-]+\.vcd"\s*\)/g, '')
  if (/[\x60]|\b(?:import|export|bind|DPI)\b/.test(source))
    throw new SimulationSourceError('Unsupported simulation directive')
  for (const [task] of source.matchAll(/\$[\w$]+/g)) {
    if (
      !synthesizableSystemFunctions.has(task) &&
      !/^\$(?:finish|fatal|error|warning|info|display|write|monitor|strobe|time|realtime|timeformat|dumpvars|dumpoff|dumpon|random|urandom|urandom_range|isunknown|countones|onehot|onehot0|past|rose|fell|stable)$/.test(
        task,
      )
    )
      throw new SimulationSourceError('Unsupported simulation system task')
  }
}

export function runSimulatorTool(
  bin: string,
  args: string[],
  cwd: string,
  limit: number,
  timeout = 10000,
) {
  return new Promise<{
    ok: boolean
    output: Buffer
    timedOut: boolean
    overflow: boolean
  }>((resolve, reject) => {
    const limited = process.platform === 'linux' && existsSync('/usr/bin/prlimit')
    const child = spawn(
      limited ? '/usr/bin/prlimit' : bin,
      limited
        ? ['--fsize=' + maxWave, '--as=1073741824', '--core=0', '--', bin, ...args]
        : args,
      {
        cwd,
        env: { PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
        detached: process.platform !== 'win32',
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    )
    let timedOut = false,
      overflow = false,
      size = 0
    const chunks: Buffer[] = []
    function kill() {
      if (child.pid && process.platform !== 'win32') {
        try {
          process.kill(-child.pid, 'SIGKILL')
          return
        } catch {
          /* process may already have exited */
        }
      }
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => {
      timedOut = true
      kill()
    }, timeout)
    function collect(chunk: Buffer) {
      if (overflow) return
      chunks.push(chunk.subarray(0, limit - size))
      size += chunk.length
      if (size > limit) {
        overflow = true
        kill()
      }
    }
    child.stdout.on('data', collect)
    child.stderr.on('data', collect)
    child.once('error', (e) => {
      clearTimeout(timer)
      reject(e)
    })
    child.once('close', (code) => {
      clearTimeout(timer)
      resolve({
        ok: code === 0 && !timedOut && !overflow,
        output: Buffer.concat(chunks),
        timedOut,
        overflow,
      })
    })
  })
}

const observerTop = '__ecc_rtl_studio_vcd_observer'
const observerFile = observerTop + '.v'
function needsObserver(input: DesktopRtlStudioSimulateRequest) {
  const source = stripCommentsAndStrings(input.testbench.content)
  const name = input.testbenchTop.replaceAll('$', '\\$')
  return (
    input.testbenchTop !== observerTop &&
    !input.files.some((f) => f.path === observerFile) &&
    input.testbench.path !== observerFile &&
    !/\$dumpfile\b/.test(source) &&
    new RegExp('\\bmodule\\s+' + name + '\\s*(?:\\(\\s*\\))?\\s*;').test(source)
  )
}

const maxParsedVcd = 2 * 1024 * 1024
async function readWave(dir: string) {
  const name = (await readdir(dir, { withFileTypes: true })).find(
    (n) => n.isFile() && n.name.endsWith('.vcd'),
  )?.name
  if (!name) return { vcdOversized: false }
  const file = await open(join(dir, name), 'r')
  try {
    const { size } = await file.stat()
    const vcdOversized = size > maxParsedVcd || size >= maxWave
    const head = Buffer.alloc(Math.min(size, maxParsedVcd))
    const { bytesRead } = await file.read(head, 0, head.length, 0)
    const tail = Buffer.alloc(Math.min(size, 2048))
    await file.read(tail, 0, tail.length, size - tail.length)
    return {
      vcdOversized,
      vcdText: head.toString('utf8', 0, bytesRead),
      vcdTail: redactSecrets(tail.toString('utf8'), null),
    }
  } finally {
    await file.close()
  }
}

// Only plural count summaries can suppress an assignment. A singular
// "ERROR: 0 != 1" is a diagnostic, even when a later line prints PASS.
function desktopFailures(output: string) {
  const failures = new Set<string>()
  for (const line of output.split(/\r?\n/)) {
    const rest = line.replace(
      /\b(?:(?:0+|no)\s+(?:errors|failures)|(?:errors|failures)\s*[:=]\s*0+(?!\s*[!=<>]|\.\d))\b/gi,
      '',
    )
    if (/\b(?:failures?|errors?)\b/i.test(rest)) failures.add(line.trim().slice(0, 400))
    if (failures.size === 8) break
  }
  return [...failures]
}

export async function runIsolatedSimulation(
  input: DesktopRtlStudioSimulateRequest,
  discover = discoverRtlTool,
): Promise<DesktopRtlStudioSimulateResult> {
  validateDraft(input)
  if (!hasCompleteModule(input.testbench.content, input.testbenchTop))
    throw Error('Missing testbench top module')
  const files = [...input.files, input.testbench]
  for (const f of files) checkSimulationSource(f.content)
  const base = { available: true, simulatorAvailable: true, passed: false }
  try {
    const [compiler, runner] = await Promise.all([
      discover('iverilog', process.env),
      discover('vvp', process.env),
    ])
    if (!compiler || !runner || !existsSync(compiler) || !existsSync(runner))
      return unavailable
    return await withRtlFiles(files, async (dir) => {
      const units = files.filter((f) => /\.s?v$/i.test(f.path)).map((f) => './' + f.path)
      const build = (top: string, sources: string[]) =>
        runSimulatorTool(
          compiler,
          ['-g2012', '-s', top, '-o', 'design.vvp', ...sources],
          dir,
          outputLimit,
        )
      const observe = needsObserver(input)
      if (observe) {
        await writeFile(
          join(dir, observerFile),
          [
            'module ' + observerTop + ';',
            input.testbenchTop + ' __ecc_tb();',
            'initial begin $dumpfile("sim.vcd"); $dumpvars(0, __ecc_tb); end',
            'endmodule',
            '',
          ].join('\n'),
          { flag: 'wx', mode: 0o600 },
        )
      }
      let compile = observe
        ? await build(observerTop, [...units, './' + observerFile])
        : await build(input.testbenchTop, units)
      if (
        observe &&
        !compile.ok &&
        !compile.timedOut &&
        !compile.overflow &&
        compile.output.includes(observerTop)
      )
        compile = await build(input.testbenchTop, units)
      const run = compile.ok
        ? await runSimulatorTool(
            runner,
            ['-n', 'design.vvp'],
            dir,
            outputLimit - compile.output.length,
          )
        : undefined
      const result = run ?? compile
      const runOutput = stripVTControlCharacters(run?.output.toString('utf8') ?? '')
      const output =
        stripVTControlCharacters(compile.output.toString('utf8')) + '\n' + runOutput
      const { failureKind } = classifySimulationOutput({
        compiled: compile.ok,
        timedOut: result.timedOut,
        stdout: output,
      })
      const failures = desktopFailures(output)
      const passed =
        !failures.length &&
        !!run?.ok &&
        /^\s*PASS\b/im.test(runOutput) &&
        failureKind === 'none'
      const { vcdText, vcdTail, vcdOversized } = await readWave(dir)
      const verdict = sanitizeSimulationDiagnostics(
        summarizeSimulationDiagnostics({
          status: result.timedOut
            ? 'timeout'
            : !compile.ok
              ? 'compile_error'
              : passed
                ? 'passed'
                : 'runtime_error',
          passed,
          stdout: output,
          stderr: '',
          vcdText,
          vcdOversized,
        }),
      )
      if (failures.length) {
        verdict.failedChecks = [
          ...new Set([
            ...failures.map((line) => cleanDiagnostic(line)),
            ...verdict.failedChecks,
          ]),
        ].slice(0, 8)
        verdict.summary = verdict.summary.replace(
          /失败检查 \d+ 条/,
          '失败检查 ' + verdict.failedChecks.length + ' 条',
        )
      }
      const summary = result.overflow
        ? '仿真输出超限'
        : result.timedOut
          ? '仿真超时'
          : !passed && run?.ok && !verdict.failedChecks.length
            ? '缺少 PASS 自检结果'
            : verdict.summary
      return {
        ...base,
        passed,
        summary,
        output: cleanDiagnostic(output),
        vcdTail,
        vcdOversized,
        diagnostics: { ...verdict, summary },
      }
    })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return unavailable
    return { ...unavailable, summary: '仿真失败' }
  }
}
