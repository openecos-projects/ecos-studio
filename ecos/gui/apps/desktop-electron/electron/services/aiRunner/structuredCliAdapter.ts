import { spawn } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { redactCopilotText, type AiEgressPolicy } from '@ecos/ai-core'

interface StructuredRequest<T> {
  tool: 'claude' | 'codex'
  egressPolicy: AiEgressPolicy
  prompt: string
  validate: (value: unknown) => T
  timeoutMs?: number
  signal?: AbortSignal
  secrets?: string[]
}
const flags = {
  claude: [
    '--print',
    '--safe-mode',
    '--tools',
    '',
    '--strict-mcp-config',
    '--mcp-config',
    '{"mcpServers":{}}',
    '--no-session-persistence',
    '--output-format',
    'text',
  ],
  codex: [
    'exec',
    '--ephemeral',
    '--ignore-user-config',
    '--skip-git-repo-check',
    '--sandbox',
    'read-only',
    '-c',
    'mcp_servers={}',
    '-c',
    'approval_policy="never"',
    '-c',
    'features.shell_tool=false',
    '-',
  ],
}
function invoke(
  tool: keyof typeof flags,
  dir: string,
  prompt: string,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  return new Promise<string>((resolve, reject) => {
    const env: NodeJS.ProcessEnv = {}
    for (const name of [
      'HOME',
      'PATH',
      'LANG',
      'CODEX_HOME',
      'XDG_CONFIG_HOME',
      tool === 'claude' ? 'ANTHROPIC_API_KEY' : 'OPENAI_API_KEY',
    ])
      env[name] = process.env[name]
    const child = spawn(tool, flags[tool], {
      cwd: dir,
      env,
      detached: true,
      stdio: 'pipe',
    })
    let bytes = 0,
      failure: Error | undefined,
      kill: NodeJS.Timeout | undefined
    const chunks: Buffer[] = []
    const terminate = (sig: NodeJS.Signals) => {
      if (!child.pid) return
      try {
        process.kill(-child.pid, sig)
      } catch {
        child.kill(sig)
      }
    }
    const stop = (message: string) => {
      if (failure) return
      failure = Error(message)
      terminate('SIGTERM')
      kill = setTimeout(() => terminate('SIGKILL'), 250)
    }
    const abort = () => stop('Structured CLI timed out or aborted')
    signal.addEventListener('abort', abort, { once: true })
    child.on('error', () => stop('Structured CLI unavailable'))
    child.stdin.on('error', () => stop('CLI stdin failed'))
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (data: Buffer) => {
        bytes += data.length
        if (bytes > 256 * 1024) stop('CLI output exceeded limit')
        else if (stream === child.stdout) chunks.push(data)
      })
    child.on('close', (code) => {
      signal.removeEventListener('abort', abort)
      clearTimeout(kill)
      if (failure || code !== 0) reject(failure ?? Error('Structured CLI failed'))
      else resolve(Buffer.concat(chunks).toString('utf8'))
    })
    child.stdin.end(prompt)
  })
}
export class StructuredCliAdapter {
  async run<T>(request: StructuredRequest<T>): Promise<T> {
    const { tool, egressPolicy, prompt, validate } = request
    if (egressPolicy !== 'external_allowed' || !Object.hasOwn(flags, tool))
      throw Error('Structured CLI blocked by egress policy')
    const secrets = [
      ...(request.secrets ?? []),
      process.env.OPENAI_API_KEY ?? '',
      process.env.ANTHROPIC_API_KEY ?? '',
    ]
    const input = redactCopilotText(prompt, secrets)
    if (Buffer.byteLength(input) > 128 * 1024) throw Error('Prompt too large')
    const signal = AbortSignal.any([
      AbortSignal.timeout(request.timeoutMs ?? 60000),
      ...(request.signal ? [request.signal] : []),
    ])
    const dir = await mkdtemp(join(tmpdir(), 'ecos-structured-'))
    try {
      for (const suffix of [
        '',
        '\nReturn only valid JSON matching the requested schema.',
      ]) {
        const raw = await invoke(tool, dir, input + suffix, signal)
        if (redactCopilotText(raw, secrets) !== raw) throw Error('Unsafe CLI response')
        try {
          const data: unknown = JSON.parse(raw)
          const text = JSON.stringify(data)
          if (redactCopilotText(text, secrets) === text) return validate(data)
        } catch {
          /* One schema repair attempt without echoing model output. */
        }
      }
      throw Error('Invalid structured JSON')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
}
