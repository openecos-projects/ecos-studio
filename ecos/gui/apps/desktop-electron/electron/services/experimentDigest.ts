import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { open, opendir, lstat } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import type { ProjectManifest } from '@ecos-studio/shared'
import { withSourceDirectory, workspaceRelativePath } from './studioSourcesJail'

const extensions = new Set([
  '.v',
  '.sv',
  '.vh',
  '.svh',
  '.sdc',
  '.f',
  '.flist',
  '.json',
  '.toml',
  '.txt',
  '.md',
  '.tcl',
])

async function collect(origin: string) {
  const pending = ['']
  const paths: string[] = []
  let entries = 0
  while (pending.length) {
    const relative = pending.pop()!
    await withSourceDirectory(join(origin, relative), async (dir, verify) => {
      for await (const entry of await opendir(dir)) {
        if (++entries > 4096) throw Error('Origin entry limit exceeded')
        if (
          /[:\\]/.test(entry.name) ||
          [...entry.name].some((c) => c < ' ' || c === '\x7f')
        )
          continue
        const path = relative ? relative + '/' + entry.name : entry.name
        if (entry.isDirectory() && path !== 'pre_CTS' && path !== 'post_CTS')
          pending.push(path)
        if (
          entry.isFile() &&
          path !== 'timing_constraints_template.tcl' &&
          extensions.has(extname(path).toLowerCase())
        ) {
          if (paths.length === 64) throw Error('Origin source limit exceeded')
          paths.push(path)
        }
      }
      await verify()
    })
  }
  return paths.sort()
}

// ECC forks can share source inodes. Count only matching paths in registered sibling origins.
async function verifiedLinks(
  origins: Set<string>,
  origin: string,
  path: string,
  source: BigIntStats,
) {
  let count = 1n
  for (const other of origins) {
    if (count === source.nlink) break
    if (other === origin) continue
    const alias = await withSourceDirectory(join(other, dirname(path)), (dir) =>
      lstat(join(dir, basename(path)), { bigint: true }),
    ).catch(() => null)
    if (
      alias?.isFile() &&
      alias.ino === source.ino &&
      alias.dev === source.dev &&
      alias.ctimeNs === source.ctimeNs
    )
      count++
  }
  return count === source.nlink
}

export async function workspaceSourceDigest(
  directory: string,
  manifest?: ProjectManifest,
) {
  const origin = join(directory, 'origin')
  const paths = await collect(origin)
  if (!paths.length) return null
  const origins = new Set(
    manifest?.workspaces.map((w) =>
      join(
        manifest.root_path,
        workspaceRelativePath(manifest.root_path, w.workspace_path),
        'origin',
      ),
    ),
  )
  const hash = createHash('sha256')
  let remaining = 32 * 1024 * 1024
  for (const path of paths) {
    await withSourceDirectory(join(origin, dirname(path)), async (dir, verify) => {
      const target = join(dir, basename(path))
      const file = await open(
        target,
        constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
      )
      try {
        const stat = await file.stat({ bigint: true })
        if (
          !stat.isFile() ||
          stat.size > BigInt(remaining) ||
          !(await verifiedLinks(origins, origin, path, stat))
        )
          throw Error('Unverified source')
        const size = Number(stat.size)
        hash.update(path).update('\0').update(String(size)).update('\0')
        const buffer = Buffer.alloc(Math.min(size, 65536))
        for (let offset = 0; offset < size; ) {
          const { bytesRead } = await file.read(
            buffer,
            0,
            Math.min(size - offset, buffer.length),
            offset,
          )
          if (!bytesRead) throw Error('Short source read')
          hash.update(buffer.subarray(0, bytesRead))
          offset += bytesRead
        }
        remaining -= size
        await verify()
        const current = await lstat(target, { bigint: true })
        if (
          current.dev !== stat.dev ||
          current.ino !== stat.ino ||
          current.ctimeNs !== stat.ctimeNs ||
          current.size !== stat.size ||
          current.nlink !== stat.nlink
        )
          throw Error('Source changed')
      } finally {
        await file.close()
      }
    })
  }
  return 'sha256:' + hash.digest('hex')
}
