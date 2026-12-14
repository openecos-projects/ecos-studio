import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { assertEccCliPlatformSupported } from './cliProcess'

const DEFAULT_LOCK_TIMEOUT_SECONDS = 5
const LOCK_PROCESS_GRACE_MS = 1_000
export const SHARED_FLOCK_HOLDER_COMMAND =
  "printf 'locked\\n'; IFS= read -r line && [ \"$line\" = 'release' ] && printf 'released\\n'"

type ParameterAccess = 'read' | 'write'

// ECC parameter writes use --no-wait. Keep our own shared readers from
// colliding with those writes while leaving external lock contention to ECC.
export class WorkspaceParameterAccess {
  private readonly pending = new Map<string, Map<Promise<unknown>, ParameterAccess>>()

  async run<T>(directory: string, mode: ParameterAccess, operation: () => Promise<T>) {
    const pending =
      this.pending.get(directory) ?? new Map<Promise<unknown>, ParameterAccess>()
    this.pending.set(directory, pending)
    const blockers = [...pending].filter(
      ([, prior]) => mode === 'write' || prior === 'write',
    )
    const result = Promise.allSettled(blockers.map(([task]) => task)).then(operation)
    pending.set(result, mode)
    try {
      return await result
    } finally {
      pending.delete(result)
      if (!pending.size) this.pending.delete(directory)
    }
  }
}

export function workspaceLockPaths(resolvedWorkspaceDir: string) {
  const parent = dirname(resolvedWorkspaceDir)
  const name = basename(resolvedWorkspaceDir)
  const transactionBackupDir = join(
    resolvedWorkspaceDir,
    'home',
    '.workspace-configuration-backup',
  )
  return {
    workspaceLock: join(parent, `${name}.lock`),
    configurationLock: join(parent, `.${name}.configuration.lock`),
    transactionBackupDir,
    transactionDiscardDir: `${transactionBackupDir}.discard`,
  }
}

export function hasWorkspaceConfigurationTransaction(resolvedWorkspaceDir: string) {
  const { transactionBackupDir, transactionDiscardDir } =
    workspaceLockPaths(resolvedWorkspaceDir)
  return existsSync(transactionBackupDir) || existsSync(transactionDiscardDir)
}

export interface SharedFlockHandle {
  pid?: number
  release(options?: { verifyHeld?: boolean }): Promise<void>
}

async function acquireFlock(
  lockPath: string,
  mode: 'shared' | 'exclusive',
  timeoutSeconds = DEFAULT_LOCK_TIMEOUT_SECONDS,
): Promise<SharedFlockHandle> {
  const child = spawn(
    'flock',
    [
      // Exec the holder in place so killing the child also releases the lock.
      '--no-fork',
      `--${mode}`,
      '--timeout',
      String(timeoutSeconds),
      '--',
      lockPath,
      '/bin/sh',
      '-c',
      SHARED_FLOCK_HOLDER_COMMAND,
    ],
    { shell: false, stdio: ['pipe', 'pipe', 'pipe'] },
  )
  let output = ''
  let diagnostic = ''
  let ready = false
  let releasing = false
  let unexpectedExitError: Error | null = null
  const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>(
    (resolve) => {
      child.once('close', (code, signal) => resolve({ code, signal }))
    },
  )
  const recordUnexpectedLoss = (detail: string) => {
    unexpectedExitError ??= new Error(
      `Shared ECC Workspace lock holder for ${lockPath} exited unexpectedly: ${detail}`,
    )
  }
  let releasePending: Promise<{ held: boolean; detail: string }> | undefined
  const release = async (options?: { verifyHeld?: boolean }): Promise<void> => {
    releasing = true
    releasePending ??= (async () => {
      const killTimer = setTimeout(() => child.kill('SIGKILL'), LOCK_PROCESS_GRACE_MS)
      if (!child.stdin.writableEnded && !child.stdin.destroyed) {
        child.stdin.end('release\n')
      }
      try {
        const { code, signal } = await closed
        const held =
          !unexpectedExitError &&
          code === 0 &&
          signal === null &&
          output === 'locked\nreleased\n'
        const detail =
          diagnostic.trim() ||
          (signal ? `terminated by ${signal}` : `flock exited (${code})`)
        return { held, detail }
      } finally {
        clearTimeout(killTimer)
      }
    })()
    const outcome = await releasePending
    if (options?.verifyHeld && !outcome.held) {
      throw (
        unexpectedExitError ??
        new Error(
          `Shared ECC Workspace lock holder for ${lockPath} did not survive through release: ${outcome.detail}`,
        )
      )
    }
  }
  let readyTimer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      const fail = (detail: string) => {
        if (ready) {
          if (!releasing) recordUnexpectedLoss(detail)
          return
        }
        reject(
          new Error(
            `Could not acquire ${mode} ECC Workspace lock ${lockPath}: ${detail}`,
          ),
        )
      }
      child.stdout.setEncoding('utf8').on('data', (chunk: string) => {
        output += chunk
        if (!ready && output === 'locked\n') {
          ready = true
          resolve()
        }
      })
      child.stderr.setEncoding('utf8').on('data', (chunk: string) => {
        diagnostic += chunk
      })
      child.on('error', (error) => fail(error.message))
      child.stdin.on('error', (error) => fail(error.message))
      void closed.then(({ code, signal }) => {
        fail(
          diagnostic.trim() ||
            (signal
              ? `terminated by ${signal}`
              : code === 1 && !ready
                ? 'lock wait timed out'
                : `flock exited (${code})`),
        )
      })
      readyTimer = setTimeout(
        () => fail('flock readiness timed out'),
        timeoutSeconds * 1_000 + LOCK_PROCESS_GRACE_MS,
      )
    })
  } catch (error) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL')
    }
    await release({ verifyHeld: false })
    throw error
  } finally {
    clearTimeout(readyTimer)
  }
  return { pid: child.pid, release }
}

export function withWorkspaceConfigurationReadLock<T>(
  workspaceDirectory: string,
  fn: (resolvedDirectory: string) => Promise<T>,
  options?: WorkspaceLockOptions,
): Promise<T> {
  return withWorkspaceConfigurationLock(workspaceDirectory, fn, 'shared', options)
}

interface WorkspaceLockOptions {
  timeoutSeconds?: number
  onLocksAcquired?: (holders: {
    workspaceLock: SharedFlockHandle
    configurationLock: SharedFlockHandle
  }) => void
}

export async function withWorkspaceConfigurationLock<T>(
  workspaceDirectory: string,
  fn: (resolvedDirectory: string) => Promise<T>,
  mode: 'shared' | 'exclusive',
  options?: WorkspaceLockOptions,
): Promise<T> {
  assertEccCliPlatformSupported()
  const resolvedDir = await realpath(workspaceDirectory)
  const { workspaceLock, configurationLock } = workspaceLockPaths(resolvedDir)
  // Follow ECC's writer order. Configuration transactions may nest inside a Workspace lock.
  const workspaceHandle = await acquireFlock(workspaceLock, mode, options?.timeoutSeconds)
  let verifyWorkspace = false
  try {
    const configurationHandle = await acquireFlock(
      configurationLock,
      mode,
      options?.timeoutSeconds,
    )
    let result!: T
    let fnSucceeded = false
    try {
      options?.onLocksAcquired?.({
        workspaceLock: workspaceHandle,
        configurationLock: configurationHandle,
      })
      result = await fn(resolvedDir)
      fnSucceeded = true
    } finally {
      await configurationHandle.release({ verifyHeld: fnSucceeded })
    }
    verifyWorkspace = true
    await workspaceHandle.release({ verifyHeld: true })
    return result
  } finally {
    if (!verifyWorkspace) {
      await workspaceHandle.release({ verifyHeld: false })
    }
  }
}
