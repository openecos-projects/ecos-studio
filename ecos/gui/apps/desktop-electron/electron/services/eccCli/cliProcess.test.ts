import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { EccCliCommandError, EccCliProcess } from './cliProcess'

describe('EccCliProcess', () => {
  it('uses argv without a shell and captures bounded output', async () => {
    const cli = new EccCliProcess({
      resolveLaunch: () => ({
        command: process.execPath,
        args: ['-e', 'process.stdout.write(JSON.stringify(process.argv.slice(1)))'],
      }),
    })
    const result = await cli.run(['value with spaces', '$(exit 91)'])
    expect(JSON.parse(result.stdout)).toEqual(['value with spaces', '$(exit 91)'])
  })

  it('reports the CLI exit code and stderr', async () => {
    const cli = new EccCliProcess({
      resolveLaunch: () => ({
        command: process.execPath,
        args: ['-e', 'process.stderr.write("busy"); process.exit(20)'],
      }),
    })
    await expect(cli.run([])).rejects.toMatchObject({
      exitCode: 20,
      stderr: 'busy',
    } satisfies Partial<EccCliCommandError>)
  })

  it.each(['stdout', 'stderr'])(
    'bounds %s even if the child does not exit',
    async (stream) => {
      const cli = new EccCliProcess({
        resolveLaunch: () => ({
          command: process.execPath,
          args: [
            '-e',
            `process.${stream}.write("0123456789");setInterval(() => {}, 1000)`,
          ],
        }),
      })
      await expect(
        cli.run([], {
          maxStdoutBytes: 8,
          maxStderrBytes: 8,
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow(`ECC CLI ${stream} exceeds 8 bytes`)
    },
  )

  it.runIf(process.platform === 'linux')(
    'starts a timeout-only CLI in its own process group',
    async () => {
      const cli = new EccCliProcess({
        resolveLaunch: () => ({
          command: process.execPath,
          args: [
            '-e',
            `const stat = require('node:fs').readFileSync('/proc/self/stat','utf8'); console.log(process.pid, stat.split(' ')[4])`,
          ],
        }),
      })
      const result = await cli.run([], { timeoutMs: 5000 })
      const [pid, group] = result.stdout.trim().split(' ')
      expect(group).toBe(pid)
    },
  )

  it('times out a read process that ignores SIGTERM', async () => {
    const cli = new EccCliProcess({
      resolveLaunch: () => ({
        command: process.execPath,
        args: ['-e', 'process.on("SIGTERM", () => {});setInterval(() => {}, 1000)'],
      }),
    })
    await expect(
      cli.run([], {
        timeoutMs: 150,
        signal: new AbortController().signal,
      }),
    ).rejects.toMatchObject({ name: 'TimeoutError' })
  })

  it('cancels a pending runtime lookup without starting the command later', async () => {
    const controller = new AbortController()
    const launch = Promise.withResolvers<{ command: string }>()
    const envProvider = vi.fn()
    const cli = new EccCliProcess({ resolveLaunch: () => launch.promise, envProvider })
    const read = cli.run([], { signal: controller.signal })
    controller.abort()
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    launch.resolve({ command: process.execPath })
    await launch.promise
    expect(envProvider).not.toHaveBeenCalled()
  })

  it('rejects an unavailable launcher without leaking stream rejections', async () => {
    const cli = new EccCliProcess({
      resolveLaunch: () => ({ command: '/not-an-ecc-cli' }),
    })
    await expect(
      cli.run([], { signal: new AbortController().signal }),
    ).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('redirects detached bootstrap output to a persistent log', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'ecc-cli-detached-'))
    const logFile = join(directory, 'log', 'run.log')
    const cli = new EccCliProcess({
      resolveLaunch: () => ({
        command: process.execPath,
        args: [
          '-e',
          'process.stdout.write("bootstrap-out\\n"); process.stderr.write("bootstrap-error\\n")',
        ],
      }),
    })
    try {
      await cli.spawnDetached([], { logFile })
      const content = await waitForFile(logFile)
      expect(content).toContain('bootstrap-out')
      expect(content).toContain('bootstrap-error')
    } finally {
      await rm(directory, { force: true, recursive: true })
    }
  })
})

it('uses stdout when a plain CLI error is not written to stderr', async () => {
  const cli = new EccCliProcess({
    resolveLaunch: () => ({
      command: process.execPath,
      args: [
        '-e',
        'process.stdout.write("kind=error error=workspace_busy reason=busy"); process.exit(1)',
      ],
    }),
  })
  await expect(cli.run([])).rejects.toMatchObject({
    code: 'workspace_busy',
    message: 'kind=error error=workspace_busy reason=busy',
  })
})

it('prefers a structured CLI error over loader warnings on stderr', async () => {
  const cli = new EccCliProcess({
    resolveLaunch: () => ({
      command: process.execPath,
      args: [
        '-e',
        [
          'process.stderr.write("bash: /opt/conda/lib/libtinfo.so.6: no version information available (required by bash)\\n")',
          'process.stdout.write("kind=error error=env_not_ready component=placeopt\\n")',
          'process.exit(1)',
        ].join(';'),
      ],
    }),
  })
  await expect(cli.run([])).rejects.toMatchObject({
    code: 'env_not_ready',
    message: 'kind=error error=env_not_ready component=placeopt',
  })
})

it('extracts a stable code from the default pretty error output', async () => {
  const cli = new EccCliProcess({
    resolveLaunch: () => ({
      command: process.execPath,
      args: [
        '-e',
        'process.stdout.write("error\\n  derived_configs_modified config files changed\\n"); process.exit(1)',
      ],
    }),
  })
  await expect(cli.run([])).rejects.toMatchObject({
    code: 'derived_configs_modified',
  })
})

async function waitForFile(path: string): Promise<string> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    const content = await readFile(path, 'utf8').catch(() => '')
    if (content.includes('bootstrap-out') && content.includes('bootstrap-error')) {
      return content
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  throw new Error('Detached ECC bootstrap log was not written')
}
