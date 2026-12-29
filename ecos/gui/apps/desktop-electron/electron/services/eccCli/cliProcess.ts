import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { dirname } from 'node:path'

const DEFAULT_OUTPUT_LIMIT = 4 * 1024 * 1024

/**
 * The CLI contract 1 process identity (pidfd, signals, detached lifecycle)
 * is Linux-only; every other platform must fail closed before any backend
 * ECC operation (gui_in_cli.md §12.4, extend_cli.md §16/§21.4).
 */
export function assertEccCliPlatformSupported(
  platform: NodeJS.Platform = process.platform,
): void {
  if (platform === 'linux') return
  throw Object.assign(
    new Error(`ECC CLI backend is only supported on Linux, not on ${platform}.`),
    { code: 'ECC_CLI_PLATFORM_UNSUPPORTED' },
  )
}

export interface EccCliLaunch {
  args?: string[]
  command: string
}

export interface EccCliProcessOptions {
  onDiagnostic?: (text: string) => void
  envProvider?: () => NodeJS.ProcessEnv | Promise<NodeJS.ProcessEnv>
  resolveLaunch(): EccCliLaunch | Promise<EccCliLaunch>
}

export interface EccCliRunOptions {
  beforeSpawn?: () => Promise<void> | void
  cwd?: string
  logFile?: string
  maxStderrBytes?: number
  maxStdoutBytes?: number
  /** Cancellable reads run in their own process group, including runtime launchers. */
  signal?: AbortSignal
  stdin?: string | Uint8Array
  timeoutMs?: number
}

export interface EccCliResult {
  exitCode: number
  stderr: string
  stdout: string
}

export class EccCliCommandError extends Error {
  readonly code?: string

  constructor(
    readonly exitCode: number,
    readonly stderr: string,
    readonly stdout: string,
  ) {
    const stderrText = stderr.trim()
    const stdoutText = stdout.trim()
    // ECC writes structured command failures to stdout. Prefer that over
    // loader noise on stderr (for example the conda libtinfo version warning)
    // so callers surface the actual failure instead of only the warning.
    const jsonError = jsonCommandError(stdoutText)
    const message =
      jsonError?.message ||
      (eccErrorCode(stdoutText) ? stdoutText : stderrText || stdoutText) ||
      `ECC CLI exited with status ${exitCode}`
    super(message)
    this.name = 'EccCliCommandError'
    this.code = jsonError?.code ?? eccErrorCode(message)
  }
}

export function processNotFound(error: unknown) {
  return (
    error instanceof EccCliCommandError &&
    (error.exitCode === 22 ||
      error.code === 'process_not_found' ||
      (!error.code && /\bprocess_not_found\b/.test(error.message)))
  )
}

function jsonCommandError(stdout: string): { code: string; message: string } | undefined {
  if (!stdout.startsWith('[') && !stdout.startsWith('{')) return
  try {
    const parsed: unknown = JSON.parse(stdout)
    const record: unknown = Array.isArray(parsed)
      ? parsed.find((r) => r?.kind === 'error')
      : parsed
    if (
      record &&
      typeof record === 'object' &&
      'kind' in record &&
      record.kind === 'error' &&
      'error' in record &&
      typeof record.error === 'string'
    ) {
      const reason =
        'reason' in record && typeof record.reason === 'string' ? record.reason : ''
      return {
        code: record.error,
        message: reason ? record.error + ': ' + reason : record.error,
      }
    }
  } catch {
    // A truncated JSON record still has a useful raw stderr/stdout fallback.
  }
}

function eccErrorCode(message: string): string | undefined {
  const plain = message.match(/(?:^|\n)kind=error\s+error=([a-z][a-z0-9_]*)\b/)
  if (plain) return plain[1]
  const pretty = message.match(/(?:^|\n)error\s*\n\s+([a-z][a-z0-9_]*)\b/)
  return pretty?.[1]
}

export class EccCliProcess {
  constructor(private readonly options: EccCliProcessOptions) {}

  async run(
    args: readonly string[],
    options: EccCliRunOptions = {},
  ): Promise<EccCliResult> {
    options.signal?.throwIfAborted()
    const launch = await cancellable(this.options.resolveLaunch(), options.signal)
    const env = await cancellable(this.options.envProvider?.(), options.signal)
    options.signal?.throwIfAborted()
    const grouped =
      (!!options.signal || !!options.timeoutMs) && process.platform === 'linux'
    const signals = options.signal ? [options.signal] : []
    if (options.timeoutMs && options.timeoutMs > 0)
      signals.push(AbortSignal.timeout(options.timeoutMs))
    await options.beforeSpawn?.()
    options.signal?.throwIfAborted()
    const child = spawn(launch.command, [...(launch.args ?? []), ...args], {
      cwd: options.cwd,
      detached: grouped,
      env,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    // Observe both streams immediately. An oversized response can reject before
    // process exit, which would otherwise surface as an unhandled rejection.
    const output = Promise.all([
      childExit(child),
      collect(child, 'stdout', options.maxStdoutBytes ?? DEFAULT_OUTPUT_LIMIT),
      collect(child, 'stderr', options.maxStderrBytes ?? DEFAULT_OUTPUT_LIMIT),
    ])
    const inputFailure = new Promise<never>((_, reject) =>
      child.stdin.once('error', reject),
    )
    child.stdin.end(options.stdin)
    const [exitCode, stdout, stderr] = await cancellable(
      Promise.race([output, inputFailure]),
      signals.length ? AbortSignal.any(signals) : undefined,
    ).catch((error) => {
      terminate(child, grouped)
      throw error
    })
    if (exitCode !== 0) {
      this.options.onDiagnostic?.(stdout)
      this.options.onDiagnostic?.(stderr)
      throw new EccCliCommandError(exitCode, stderr, stdout)
    }
    return { exitCode, stdout, stderr }
  }

  async spawnDetached(
    args: readonly string[],
    options: Pick<EccCliRunOptions, 'cwd' | 'logFile'> = {},
  ): Promise<ChildProcess> {
    const launch = await this.options.resolveLaunch()
    const env = await this.options.envProvider?.()
    const logHandle = options.logFile ? await openDetachedLog(options.logFile) : undefined
    try {
      const child = spawn(launch.command, [...(launch.args ?? []), ...args], {
        cwd: options.cwd,
        detached: process.platform !== 'win32',
        env,
        shell: false,
        stdio: logHandle ? ['ignore', logHandle.fd, logHandle.fd] : 'ignore',
      })
      await childSpawned(child)
      child.unref()
      return child
    } finally {
      await logHandle?.close()
    }
  }
}

async function cancellable<T>(value: T | Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return await value
  const cancelled = Promise.withResolvers<never>()
  const abort = () => cancelled.reject(signal.reason)
  if (signal.aborted) abort()
  else signal.addEventListener('abort', abort, { once: true })
  try {
    return await Promise.race([cancelled.promise, value])
  } finally {
    signal.removeEventListener('abort', abort)
  }
}

function terminate(child: ChildProcess, grouped: boolean) {
  child.stdin?.destroy()
  child.stdout?.destroy()
  child.stderr?.destroy()
  if (grouped && child.pid) {
    try {
      // A launcher can exit while its child still has the output pipes open.
      process.kill(-child.pid, 'SIGKILL')
      return
    } catch {
      // The process group may already be gone.
    }
  }
  if (child.exitCode !== null || child.signalCode !== null) return
  child.kill('SIGTERM')
  const force = setTimeout(() => child.kill('SIGKILL'), 1000)
  force.unref()
  child.once('exit', () => clearTimeout(force))
}

async function openDetachedLog(path: string) {
  await mkdir(dirname(path), { mode: 0o700, recursive: true })
  const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW
  return await open(
    path,
    constants.O_WRONLY | constants.O_CREAT | constants.O_APPEND | noFollow,
    0o600,
  )
}

function collect(
  child: ChildProcess,
  streamName: 'stdout' | 'stderr',
  limit: number,
): Promise<string> {
  const stream = child[streamName]
  if (!stream) return Promise.resolve('')
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    stream.on('data', (chunk: Buffer | string) => {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
      size += data.length
      if (size > limit) {
        reject(new Error(`ECC CLI ${streamName} exceeds ${limit} bytes`))
        return
      }
      chunks.push(data)
    })
    stream.once('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    stream.once('error', reject)
  })
}

function childExit(child: ChildProcess): Promise<number> {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code, signal) => {
      if (code !== null) resolve(code)
      else reject(new Error(`ECC CLI terminated by ${signal ?? 'an unknown signal'}`))
    })
  })
}

function childSpawned(child: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('spawn', resolve)
  })
}
