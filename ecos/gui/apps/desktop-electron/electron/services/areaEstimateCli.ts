import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { mkdir, open, realpath, writeFile } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import { parseAreaRun, type AreaRtlFile } from '@ecos-studio/shared'
import {
  decodeMeasurementOutput,
  measurementError,
  unavailableCli,
} from './measurementErrors'
import { assertEccCliPlatformSupported } from './eccCli/cliProcess'

export async function readAreaFiles(paths: string[]): Promise<AreaRtlFile[]> {
  if (!paths.length) return []
  if (paths.length > 256) throw Error('最多选择 256 个 RTL 文件')
  const files: AreaRtlFile[] = []
  let remaining = 2 * 1024 * 1024
  for (const path of paths) {
    if (!/\.s?v$/.test(path) || resolve(path) !== path || (await realpath(path)) !== path)
      throw Error('仅支持普通 .v 或 .sv 文件，不允许符号链接')
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      // Recheck the opened descriptor in case a parent directory changed after the dialog.
      if (
        process.platform === 'linux' &&
        (await realpath('/proc/self/fd/' + handle.fd)) !== path
      )
        throw Error('文件路径已改变，请重新选择。')
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > remaining)
        throw Error('请选择合计不超过 2 MiB 的普通 RTL 文件')
      const buffer = Buffer.alloc(stat.size)
      const { bytesRead } = await handle.read(buffer)
      if (bytesRead !== stat.size) throw Error('文件读取不完整，请重试')
      remaining -= bytesRead
      files.push({
        path: basename(path),
        content: new TextDecoder('utf-8', { fatal: true }).decode(buffer),
      })
    } finally {
      await handle.close()
    }
  }
  parseAreaRun({ targetProfile: 'free', files })
  return files
}

export async function stageAreaFiles(root: string, files: AreaRtlFile[]) {
  const project = join(root, 'project')
  await mkdir(project, { mode: 0o700 })
  // ECC enumerates loose sources lexically. Keep the order chosen in the dialog.
  for (const [index, file] of files.entries()) {
    const name = String(index).padStart(3, '0') + extname(file.path)
    await writeFile(join(project, name), file.content, { flag: 'wx', mode: 0o600 })
  }
  return project
}

export async function runAreaCli(
  command: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
): Promise<unknown> {
  signal.throwIfAborted()
  function start() {
    try {
      assertEccCliPlatformSupported()
      return spawn(command, args, {
        env,
        cwd,
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      })
    } catch {
      throw unavailableCli()
    }
  }
  const child = start()
  let failure: Error | undefined
  let escalation: NodeJS.Timeout | undefined
  function killGroup(kind: NodeJS.Signals) {
    if (!child.pid) return
    try {
      process.kill(-child.pid, kind)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill(kind)
    }
  }
  function stop(error: Error) {
    if (failure) return
    failure = error
    killGroup('SIGTERM')
    escalation = setTimeout(() => killGroup('SIGKILL'), 500)
  }
  const cancel = () => stop(signal.reason)
  signal.addEventListener('abort', cancel, { once: true })
  const stdout: Buffer[] = []
  const stderr: Buffer[] = []
  let bytes = 0
  function collect(chunks: Buffer[], chunk: Buffer) {
    if (failure) return
    bytes += chunk.length
    if (bytes > 4 * 1024 * 1024)
      stop(measurementError('diagnostic.contract_invalid', 'ECC 输出过大'))
    else chunks.push(chunk)
  }
  child.stdout.on('data', (chunk) => collect(stdout, chunk))
  child.stderr.on('data', (chunk) => collect(stderr, chunk))
  try {
    const status = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(unavailableCli()))
      child.once('close', resolve)
    })
    if (failure) throw failure
    return decodeMeasurementOutput(
      args,
      status,
      Buffer.concat(stdout).toString(),
      Buffer.concat(stderr).toString(),
    )
  } finally {
    signal.removeEventListener('abort', cancel)
    clearTimeout(escalation)
    if (failure) killGroup('SIGKILL')
  }
}
