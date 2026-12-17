import { classifySimulationOutput } from '@ecos/ai-core/rtl-studio'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { open, readdir } from 'node:fs/promises'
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
export function checkSimulationSource(content: string) {
  const source = content
    .replace(/\x60timescale\s+\d+\s*[munpf]?s\s*\/\s*\d+\s*[munpf]?s/g, '')
    .replace(/\$dumpfile\s*\(\s*"[\w-]+\.vcd"\s*\)/g, '')
  if (/[\x60]|\b(?:import|export|bind|DPI)\b/.test(source))
    throw Error('Unsupported simulation directive')
  for (const [task] of source.matchAll(/\$[\w$]+/g)) {
    if (
      !/^\$(?:finish|fatal|error|warning|info|display|write|monitor|strobe|time|realtime|timeformat|dumpvars|dumpoff|dumpon|clog2|bits|signed|unsigned|random|urandom|urandom_range|isunknown|countones|onehot|onehot0|past|rose|fell|stable)$/.test(
        task,
      )
    )
      throw Error('Unsupported simulation system task')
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

async function waveTail(dir: string) {
  const name = (await readdir(dir)).find((n) => n.endsWith('.vcd'))
  if (!name) return
  const file = await open(join(dir, name), 'r')
  try {
    const { size } = await file.stat()
    if (size >= maxWave) throw Error('VCD size limit exceeded')
    const tail = Buffer.alloc(Math.min(size, 2048))
    await file.read(tail, 0, tail.length, size - tail.length)
    return tail.toString('utf8')
  } finally {
    await file.close()
  }
}

export async function runIsolatedSimulation(
  input: DesktopRtlStudioSimulateRequest,
  discover = discoverRtlTool,
): Promise<DesktopRtlStudioSimulateResult> {
  validateDraft(input)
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
      const compile = await runSimulatorTool(
        compiler,
        ['-g2012', '-s', input.testbenchTop, '-o', 'design.vvp', ...units],
        dir,
        outputLimit,
      )
      const run = compile.ok
        ? await runSimulatorTool(
            runner,
            ['-n', 'design.vvp'],
            dir,
            outputLimit - compile.output.length,
          )
        : undefined
      const result = run ?? compile
      const output = Buffer.concat([
        compile.output,
        ...(run ? [run.output] : []),
      ]).toString('utf8')
      const passed =
        !!run?.ok &&
        /^\s*PASS\b/im.test(run.output.toString('utf8')) &&
        !/^\s*(?:FAIL(?:ED)?|ERROR|FATAL)\b/im.test(output)
      const verdict = classifySimulationOutput(
        { compiled: compile.ok, timedOut: result.timedOut, stdout: output },
        { passed },
      )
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
        output,
        vcdTail: await waveTail(dir),
        diagnostics: {
          failureKind: result.timedOut ? 'timeout' : verdict.failureKind,
          failedChecks: verdict.failedChecks,
        },
      }
    })
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return unavailable
    return { ...base, summary: e instanceof Error ? e.message : '仿真失败' }
  }
}
