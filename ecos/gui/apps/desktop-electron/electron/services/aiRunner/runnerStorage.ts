import { createHash, randomUUID } from 'node:crypto'
import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { homedir, hostname, userInfo } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { validateReceipt, type RunnerSession } from './runnerProtocol'

export function filesystemFromMounts(path: string, mounts: string) {
  let fsType = 'unknown'
  let longest = 0
  const target = resolve(path)
  for (const line of mounts.split('\n')) {
    const [, raw, type] = line.trim().split(/\s+/)
    if (!raw || !type) continue
    const mount = raw.replace(/\\([0-7]{3})/g, (_, octal) =>
      String.fromCharCode(parseInt(octal, 8)),
    )
    if (
      mount.length >= longest &&
      (mount === '/' || target === mount || target.startsWith(mount + '/'))
    ) {
      longest = mount.length
      fsType = type
    }
  }
  return {
    fsType,
    isNetworkFs:
      /^(?:nfs\d*|cifs|smb\d*|smbfs|ceph|lustre|gpfs|afs|9p|(?:fuse\.)?(?:sshfs|glusterfs))$/i.test(
        fsType,
      ),
  }
}

export function detectFilesystemType(dirPath: string) {
  if (process.platform === 'linux') {
    try {
      let parent = resolve(dirPath)
      while (!existsSync(parent) && dirname(parent) !== parent) parent = dirname(parent)
      return filesystemFromMounts(
        realpathSync(parent),
        readFileSync('/proc/mounts', 'utf8'),
      )
    } catch {
      // Containers may not mount procfs. Atomic JSON works on both local and network storage.
    }
  }
  return { isNetworkFs: false, fsType: 'unknown' }
}

export interface RunnerPaths {
  stateDir: string
  receiptDir?: string
  socketPath: string
}

export const MAX_SOCKET_PATH_BYTES = 103

export function runnerUid(): number {
  if (!process.getuid) throw new Error('The user runner requires Unix file ownership')
  return process.getuid()
}

export function resolveRunnerPaths(
  env: NodeJS.ProcessEnv = process.env,
  detect = detectFilesystemType,
): RunnerPaths {
  const preferred = resolve(
    env.XDG_STATE_HOME || join(env.HOME || homedir(), '.local', 'state'),
    'ecos-ai-runner',
  )
  const explicit = env.ECOS_AI_RUNNER_STATE_DIR
  const requested = explicit ? resolve(explicit) : preferred
  // Keep the account's default socket stable. Temporary HOME/XDG profiles can
  // share a runtime directory, but must not share a daemon or its local locks.
  const accountState = resolve(userInfo().homedir, '.local', 'state', 'ecos-ai-runner')
  const suffix =
    requested === accountState
      ? ''
      : '-' + createHash('sha256').update(requested).digest('hex').slice(0, 16)
  const local = `/tmp/ecos-ai-runner-${runnerUid()}${suffix}`
  const fallback = detect(requested).isNetworkFs
  const stateDir = fallback ? local : requested
  const runtime =
    env.XDG_RUNTIME_DIR && !detect(env.XDG_RUNTIME_DIR).isNetworkFs
      ? join(env.XDG_RUNTIME_DIR, 'ecos-ai-runner' + suffix)
      : local
  const socketPath = join(runtime, 'runner.sock')
  if (fallback) {
    process.emitWarning(
      'Network home detected. Using local /tmp runner state and durable atomic JSON receipts in the user state directory.',
    )
  }
  return {
    stateDir,
    socketPath:
      Buffer.byteLength(socketPath) > MAX_SOCKET_PATH_BYTES
        ? join(local, 'runner.sock')
        : socketPath,
    ...(fallback ? { receiptDir: join(requested, 'receipts') } : {}),
  }
}

export function privateDirectory(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false })
  if (!info) mkdirSync(path, { recursive: true, mode: 0o700 })
  checkDirectory(path, info)
}

function checkDirectory(path: string, info = lstatSync(path)) {
  if (!info.isDirectory() || info.uid !== runnerUid() || info.mode & 0o077)
    throw new Error('Runner requires a private, owner-only directory (0700)')
}

export function checkOwnedSocket(path: string) {
  checkDirectory(dirname(path))
  const info = lstatSync(path)
  if (!info.isSocket() || info.uid !== runnerUid() || (info.mode & 0o777) !== 0o600)
    throw new Error('Unsafe runner socket')
}

export function writeAtomic(path: string, data: unknown) {
  const temp = path + '.' + randomUUID() + '.tmp'
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify(data))
      chmodSync(temp, 0o600)
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
    const directory = openSync(dirname(path), 'r')
    try {
      fsyncSync(directory)
    } finally {
      closeSync(directory)
    }
  } finally {
    rmSync(temp, { force: true })
  }
}

function exclusive(path: string) {
  const fd = openSync(
    path,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
    0o600,
  )
  try {
    writeFileSync(fd, JSON.stringify({ pid: process.pid, host: hostname() }))
    const { dev, ino } = fstatSync(fd)
    const owned = () => {
      const current = lstatSync(path, { throwIfNoEntry: false })
      return current?.dev === dev && current.ino === ino
    }
    return {
      owned,
      release: () => {
        if (owned()) rmSync(path, { force: true })
      },
    }
  } finally {
    closeSync(fd)
  }
}

export function acquireRunnerLock(directory: string) {
  const path = join(directory, 'runner.lock')
  try {
    return exclusive(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
  }
  // Serialize reclamation and re-read the owner after winning the race.
  const reclaim = exclusive(path + '.reclaim')
  try {
    if (existsSync(path)) {
      const { pid, host } = JSON.parse(readFileSync(path, 'utf8'))
      if (!Number.isSafeInteger(pid) || pid <= 0 || (host && host !== hostname()))
        throw new Error('Unknown runner lock owner')
      try {
        process.kill(pid, 0)
        throw new Error('Runner already active')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
      rmSync(path)
    }
    return exclusive(path)
  } finally {
    reclaim.release()
  }
}

// The durable receipt is authoritative if /tmp is cleared. Never derive paths from raw RPC IDs.
export class RunnerStorage {
  private readonly local: string
  private readonly durable: string
  constructor(
    private readonly paths: RunnerPaths,
    private readonly ensureLocked = privateDirectory,
  ) {
    this.local = join(paths.stateDir, 'receipts')
    this.durable = paths.receiptDir ?? this.local
    this.prepare(this.local)
    if (this.durable !== this.local) this.prepare(this.durable)
  }

  private prepare(directory: string) {
    if (directory === this.local) {
      this.ensureLocked(this.paths.stateDir)
      privateDirectory(this.local)
    } else {
      this.ensureLocked(directory)
    }
  }

  load(): RunnerSession[] {
    return readdirSync(this.durable)
      .filter((name) => name.endsWith('.json'))
      .map((name) => {
        const path = join(this.durable, name)
        const info = lstatSync(path)
        if (!info.isFile() || info.uid !== runnerUid() || info.mode & 0o077)
          throw new Error('Unsafe runner receipt')
        return validateReceipt(JSON.parse(readFileSync(path, 'utf8')))
      })
  }

  save(session: RunnerSession, ephemeralKey?: string) {
    // Fail closed on a future executor accidentally attaching a credential
    // to a checkpoint, including model output and edited proposals.
    JSON.stringify(session, (field, value) => {
      if (
        /^(?:api[_-]?key|ephemeralKey|authorization|accessToken|sessionKey|secret)$/i.test(
          field,
        ) ||
        (ephemeralKey && typeof value === 'string' && value.includes(ephemeralKey))
      )
        throw Error('Credential in runner receipt')
      return value
    })
    const name = createHash('sha256').update(session.sessionId).digest('hex') + '.json'
    this.prepare(this.durable)
    writeAtomic(join(this.durable, name), session)
    if (this.durable !== this.local) {
      try {
        this.prepare(this.local)
        writeAtomic(join(this.local, name), session)
      } catch {
        process.emitWarning('Could not mirror durable runner receipt to local state.')
      }
    }
  }
}
