import { createHash } from 'node:crypto'
import {
  chmodSync,
  lstatSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
} from 'node:fs'
import { isAbsolute, join, sep } from 'node:path'

// Shared by the packaging step and the offline seed verifier. Never chmod a
// published tree or a symlink target. Only normalize the private staged copy.
export function runtimeTreeDigest(root: string, normalize = false): string {
  const base = realpathSync(root)
  const hash = createHash('sha256')
  const paths = readdirSync(base, { recursive: true, encoding: 'utf8' }).sort((a, b) =>
    Buffer.compare(Buffer.from(a), Buffer.from(b)),
  )
  for (const path of paths) {
    if (path === '.ecos-complete.json' || path === '.ecos-view.json') continue
    const file = join(base, path)
    const stat = lstatSync(file)
    if (stat.isSymbolicLink()) {
      const target = readlinkSync(file)
      if (isAbsolute(target) || !realpathSync(file).startsWith(base + sep))
        throw new Error(`Unsafe PlaceOpt symlink: ${path}`)
      hash.update(`L\0${path}\0${'0777'}\0${target}\0\n`)
      continue
    }
    if (!stat.isDirectory() && !stat.isFile())
      throw new Error(`Invalid PlaceOpt entry: ${path}`)
    const dir = stat.isDirectory()
    const mode = dir || stat.mode & 0o111 ? '0755' : '0644'
    if (normalize) chmodSync(file, parseInt(mode, 8))
    const content = dir
      ? ''
      : createHash('sha256').update(readFileSync(file)).digest('hex')
    hash.update(
      [dir ? 'D' : 'F', path, mode, dir ? '0' : stat.size, content].join('\0') + '\n',
    )
  }
  return hash.digest('hex')
}
