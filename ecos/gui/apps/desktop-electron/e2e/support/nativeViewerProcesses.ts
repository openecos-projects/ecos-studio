import { basename, join } from 'node:path'
import { readFile, readdir, readlink } from 'node:fs/promises'
import { expect } from 'vitest'

export async function viewerPids(workspaceDir: string) {
  const pids: number[] = []
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    const proc = join('/proc', entry)
    const argv = (await readFile(join(proc, 'cmdline'), 'utf8').catch(() => '')).split(
      '\0',
    )
    if (!argv.some((arg) => arg === workspaceDir || arg.startsWith(workspaceDir + '/')))
      continue
    const executable = await readlink(join(proc, 'exe')).catch(() => '')
    if (
      basename(executable) === 'chip-viewer-native' ||
      argv.some((arg) => basename(arg) === 'chip-viewer-native-wrapper.sh')
    )
      pids.push(Number(entry))
  }
  return pids
}

export async function terminateViewers(workspaceDir: string) {
  for (const pid of await viewerPids(workspaceDir)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
  await expect.poll(() => viewerPids(workspaceDir)).toEqual([])
}
