import { execFile, spawn } from 'node:child_process'
import { statSync } from 'node:fs'
import type { RunnerPersistenceInfo } from '@ecos-studio/shared'
import type { RunnerMeta } from './runnerProtocol'
import { homedir, userInfo } from 'node:os'
import { join } from 'node:path'
import { RunnerClient } from './runnerClient'
import type { PersistenceMode } from './runnerProtocol'
import {
  detectFilesystemType,
  resolveRunnerPaths,
  type RunnerPaths,
} from './runnerStorage'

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
  return (await inspectRunnerPersistence()).persistenceMode
}

interface LaunchOptions {
  env?: NodeJS.ProcessEnv
  paths?: RunnerPaths
  entry?: string
  windowId?: number
  timeoutMs?: number
}

export async function ensureRunnerRunning(
  options: LaunchOptions = {},
): Promise<RunnerClient> {
  const paths = options.paths ?? resolveRunnerPaths()
  const entry = options.entry ?? join(import.meta.dirname, 'runnerEntry.js')
  const entryMtimeMs = (() => {
    try {
      return statSync(entry).mtimeMs
    } catch {
      return 0
    }
  })()
  const client = new RunnerClient(paths.socketPath, options.windowId)
  const ready = async (allowRecycle = false) => {
    try {
      const meta = await client.connect()
      if ((await client.ping()) !== 'pong') return false
      if (allowRecycle && entryMtimeMs > 0 && meta.startedAt < entryMtimeMs) {
        const sessions = await client.listSessions().catch(() => null)
        const hasActive =
          !sessions ||
          sessions.some((s) => !['completed', 'failed', 'cancelled'].includes(s.status))
        if (!hasActive) {
          await client.shutdown().catch(() => {})
          client.disconnect()
          await new Promise((resolve) => setTimeout(resolve, 150))
          return false
        }
      }
      return true
    } catch {
      client.disconnect()
    }
    return false
  }
  if (await ready(true)) return client
  const args = [entry, '--socket', paths.socketPath, '--state-dir', paths.stateDir]
  if (paths.receiptDir) args.push('--receipt-dir', paths.receiptDir)
  const child = spawn(process.execPath, args, {
    detached: true,
    stdio: 'ignore',
    windowsHide: true,
    env: {
      ...(options.env ?? process.env),
      INVOCATION_ID: undefined,
      ELECTRON_RUN_AS_NODE: '1',
    },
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

export async function inspectRunnerPersistence(
  paths = process.getuid
    ? resolveRunnerPaths()
    : { stateDir: '', socketPath: '', receiptDir: undefined },
  meta?: RunnerMeta,
): Promise<RunnerPersistenceInfo> {
  const linux = process.platform === 'linux'
  const [manager, linger] = linux
    ? await Promise.all([
        query('systemctl', ['--user', 'is-system-running']),
        query('loginctl', ['show-user', userInfo().username, '-p', 'Linger']),
      ])
    : [null, null]
  const lingerEnabled =
    linger === 'Linger=yes' ? true : linger === 'Linger=no' ? false : null
  const persistenceMode =
    meta?.persistenceMode ??
    (!linux
      ? 'window_bound'
      : manager === 'running' && lingerEnabled
        ? 'systemd_user'
        : 'detached_daemon')
  return {
    ...paths,
    persistenceMode,
    lingerEnabled,
    isNetworkFs: [homedir(), paths.stateDir, paths.receiptDir].some(
      (p) => p && detectFilesystemType(p).isNetworkFs,
    ),
    pid: meta?.pid,
    instanceId: meta?.instanceId,
    guidance:
      linux && (!lingerEnabled || persistenceMode === 'detached_daemon')
        ? '关闭窗口后任务仍会继续。若需退出登录后继续运行，请启用用户服务并执行 loginctl enable-linger $USER。'
        : undefined,
  }
}

export function systemdUserUnitText(options: {
  executable: string
  entry: string
  paths?: RunnerPaths
}) {
  const quote = (path: string) => {
    if (!path.startsWith('/') || /\p{Cc}/u.test(path))
      throw Error('Expected absolute unit path')
    return JSON.stringify(path.replaceAll('%', '%%'))
  }
  const paths = options.paths
  const args = [quote(options.executable), quote(options.entry)]
  if (paths) {
    args.push('--socket', quote(paths.socketPath), '--state-dir', quote(paths.stateDir))
    if (paths.receiptDir) args.push('--receipt-dir', quote(paths.receiptDir))
  }
  return [
    '[Unit]',
    'Description=ECOS AI runner',
    '',
    '[Service]',
    'Type=simple',
    'Environment=ELECTRON_RUN_AS_NODE=1',
    'UMask=0077',
    'ExecStart=:' + args.join(' '),
    'Restart=on-failure',
    'RestartSec=3',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}
