import { execFile, spawn } from 'node:child_process'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { RunnerClient } from './runnerClient'
import type { PersistenceMode } from './runnerProtocol'
import { resolveRunnerPaths, type RunnerPaths } from './runnerStorage'

function query(command: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      { timeout: 1000, killSignal: 'SIGKILL', maxBuffer: 4096 },
      (error, stdout) => {
        resolve(error ? null : stdout.trim())
      },
    )
  })
}

export async function detectPersistenceCapability(): Promise<PersistenceMode> {
  if (process.platform !== 'linux' || !process.getuid) return 'window_bound'
  try {
    const [manager, linger] = await Promise.all([
      query('systemctl', ['--user', 'is-system-running']),
      query('loginctl', ['show-user', userInfo().username, '-p', 'Linger']),
    ])
    if (manager === 'running' && linger === 'Linger=yes') return 'systemd_user'
  } catch {
    // A missing user bus or login record does not prevent a detached process.
  }
  return 'detached_daemon'
}

interface LaunchOptions {
  paths?: RunnerPaths
  entry?: string
  windowId?: number
  timeoutMs?: number
}

export async function ensureRunnerRunning(
  options: LaunchOptions = {},
): Promise<RunnerClient> {
  const paths = options.paths ?? resolveRunnerPaths()
  const client = new RunnerClient(paths.socketPath, options.windowId)
  const ready = async () => {
    try {
      await client.connect()
      if ((await client.ping()) === 'pong') return true
    } catch {
      client.disconnect()
    }
    return false
  }
  if (await ready()) return client
  const entry = options.entry ?? join(import.meta.dirname, 'runnerEntry.js')
  const args = [entry, '--socket', paths.socketPath, '--state-dir', paths.stateDir]
  if (paths.receiptDir) args.push('--receipt-dir', paths.receiptDir)
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: { ...process.env, INVOCATION_ID: undefined, ELECTRON_RUN_AS_NODE: '1' },
  })
  let failure: Error | undefined
  child.once('error', (error) => {
    failure = error
  })
  child.unref()
  // Concurrent launches can lose the lock race and still connect to the winner.
  const deadline = Date.now() + (options.timeoutMs ?? 5000)
  while (Date.now() < deadline) {
    if (failure) throw failure
    await new Promise((resolve) => setTimeout(resolve, 50))
    if (await ready()) return client
  }
  throw new Error(
    'Runner did not become ready. Check the private socket and state directories.',
  )
}
