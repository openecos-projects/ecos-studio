import { randomUUID } from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { once } from 'node:events'
import { release } from 'node:os'
import { promisify } from 'node:util'
import { existsSync } from 'node:fs'
import { open, readdir, readlink, realpath, rename, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { frontendSourceFolder } from '@ecos-studio/shared'
import type {
  FrontendDiskEntry,
  FrontendInputs,
  FrontendSourceChange,
} from '@ecos-studio/shared'

const reserved = new Set(['runs', 'node_modules', 'build', 'dist', '__pycache__'])
const workspaceOutputs = new Set([
  'home',
  'origin',
  'log',
  'prepare_fe',
  'review_fe',
  'elab_slang',
  'lint_verilator',
])
function visible(name: string) {
  return !name.startsWith('.') && !reserved.has(name)
}

export async function openFrontendFolder(
  directory: string,
  open: (path: string) => Promise<string>,
) {
  const explorer = '/mnt/c/Windows/explorer.exe'
  if (
    process.platform === 'linux' &&
    /microsoft/i.test(release()) &&
    existsSync(explorer) &&
    existsSync('/usr/bin/wslpath')
  ) {
    const { stdout } = await promisify(execFile)('/usr/bin/wslpath', ['-w', directory])
    const windowsPath = stdout.replace(/\r?\n$/, '')
    if (!windowsPath || /[\r\n"]/.test(windowsPath))
      throw new Error('Cannot represent this folder in Explorer.')
    const child = spawn(explorer, [windowsPath], { stdio: 'ignore' })
    await once(child, 'spawn')
    child.unref()
    return
  }
  const error = await open(directory)
  if (error) throw new Error('Could not open folder: ' + error)
}

export class FrontendSourceAccess {
  private readonly picked = new Set<string>()
  constructor(readonly inputs: FrontendInputs) {}

  private get sourceRoot() {
    return this.inputs.sourceRoot ?? this.inputs.root
  }

  private local(path: string) {
    const rel = relative(this.sourceRoot, path)
    if (!rel) return true
    const parts = rel.split(sep)
    if (
      this.inputs.sourceRoot &&
      !['rtl', 'include', 'filelists', 'archive'].includes(parts[0])
    )
      return false
    return (
      !isAbsolute(rel) &&
      parts.every(visible) &&
      !(this.inputs.layout === 'workspace' && workspaceOutputs.has(parts[0]))
    )
  }

  async directory(folder: unknown) {
    if (
      typeof folder !== 'string' ||
      !isAbsolute(folder) ||
      !this.local(folder) ||
      (await realpath(folder)) !== folder ||
      !(await stat(folder)).isDirectory()
    )
      throw new Error('Select a folder inside the project.')
    return folder
  }

  async list(folder: unknown): Promise<FrontendDiskEntry[]> {
    const dir = await this.directory(folder)
    const entries = await readdir(dir, { withFileTypes: true })
    if ((await realpath(dir)) !== dir) throw new Error('Folder changed.')
    const selected = this.inputs.selection
    const links = new Map<string, string>()
    if (selected?.revision && selected.links) {
      for (const [target, rel] of Object.entries(selected.links)) {
        links.set(join(this.sourceRoot, rel), target)
      }
      const base = this.inputs.sourceRoot
        ? '.ecos'
        : this.inputs.layout === 'project'
          ? '.ecc-fe/template'
          : ''
      links.set(
        join(this.sourceRoot, 'filelists/design.f'),
        join(this.sourceRoot, base, 'origin/.rtl_sources.f'),
      )
    }
    const result: FrontendDiskEntry[] = []
    for (const entry of entries) {
      const path = join(dir, entry.name)
      if (!this.local(path)) continue
      if (entry.isSymbolicLink()) {
        const target = links.get(path)
        if (!target) continue
        const expected = entry.name === 'design.f' ? relative(dir, target) : target
        if ((await readlink(path)) !== expected)
          throw new Error('Source link changed. Reopen the project.')
        result.push({ name: entry.name, path, directory: false, target })
      } else if (entry.isDirectory() || entry.isFile()) {
        result.push({ name: entry.name, path, directory: entry.isDirectory() })
      }
    }
    return result.sort(
      (a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name),
    )
  }

  async pick(files: string[]) {
    const paths = await Promise.all(files.map((file) => realpath(file)))
    for (const path of paths) this.picked.add(path)
    return paths
  }

  async validate(
    change: FrontendSourceChange,
    approve: (paths: string[]) => Promise<boolean>,
  ) {
    const selection = this.inputs.selection
    if (
      !selection?.revision ||
      selection.revision !== change.revision ||
      change.root !== this.inputs.root
    )
      throw new Error('This selection changed or is read only. Reopen the project.')
    if (
      !Array.isArray(change.paths) ||
      !change.create ||
      typeof change.create !== 'object' ||
      Array.isArray(change.create)
    )
      throw new Error('Invalid source selection.')
    const fresh = new Set<string>()
    for (const [name, text] of Object.entries(change.create)) {
      if (
        !/^[a-z0-9_][a-z0-9_ .-]*\.s?vh?$/i.test(name) ||
        typeof text !== 'string' ||
        Buffer.byteLength(text) > 2097152
      )
        throw new Error('Use an RTL filename and at most 2 MiB of text.')
      fresh.add(join(this.sourceRoot, frontendSourceFolder(name), name))
    }
    const original = new Set(selection.paths)
    const retained = new Set(change.paths)
    const requireRead = new Set(
      Object.keys(selection.links ?? {}).filter(
        (path) => !retained.has(path) && !this.picked.has(path),
      ),
    )
    const existing: string[] = []
    for (const path of change.paths) {
      if (typeof path !== 'string' || !isAbsolute(path) || !/\.s?vh?$/i.test(path))
        throw new Error('Choose an RTL source or header.')
      if (fresh.delete(path)) continue
      if (!this.local(path) && !this.picked.has(path)) {
        if (!original.has(path))
          throw new Error('Select external sources with Add files.')
        requireRead.add(path)
      }
      existing.push(path)
    }
    if (requireRead.size && !(await approve([...requireRead])))
      throw new Error('Read access is required to validate and archive linked inputs.')
    for (const path of existing) {
      if ((await realpath(path)) !== path || !(await stat(path)).isFile())
        throw new Error('Missing or linked RTL input. Check the selection.')
    }
    if (fresh.size) throw new Error('New files must be in the selection.')
  }
}

// An approved workspace read root never grants write access to its siblings.
// Recheck the individual live source after the native confirmation dialog.
export async function saveSharedRtl(
  inputs: FrontendInputs,
  path: string,
  content: unknown,
  confirm: () => Promise<void>,
) {
  if (
    !inputs.sourceRoot ||
    !inputs.project ||
    !inputs.selection?.revision ||
    !inputs.selection.paths.includes(path) ||
    !/\.s?vh?$/i.test(path) ||
    typeof content !== 'string' ||
    content.includes('\0') ||
    Buffer.byteLength(content) > 16 * 1024 * 1024
  )
    throw new Error('Select an editable working tree source.')
  const link = inputs.selection.links?.[path]
  const root = inputs.sourceRoot
  const verify = async () => {
    if (
      (await realpath(path)) !== path ||
      inputs.project?.workspaces.some((ws) => path.startsWith(ws.root + sep))
    )
      throw new Error('Source path changed. Reopen the workspace.')
    if (link) {
      if ((await readlink(join(root, link))) !== path)
        throw new Error('Source link changed.')
    } else if (!/^(rtl|include)\//.test(relative(root, path)))
      throw new Error('Unmanaged source.')
    const info = await stat(path)
    if (!info.isFile() || info.nlink !== 1)
      throw new Error('Select a regular RTL source.')
    return info
  }
  const before = await verify()
  await confirm()
  const temporary = join(dirname(path), '.rtl-' + randomUUID() + '.tmp')
  const handle = await open(temporary, 'wx', before.mode & 0o777)
  try {
    await handle.writeFile(content, 'utf8')
    await handle.sync()
    const after = await verify()
    if (
      after.ino !== before.ino ||
      after.dev !== before.dev ||
      after.size !== before.size ||
      after.ctimeMs !== before.ctimeMs
    )
      throw new Error('The source changed on disk. Reload before saving.')
    await rename(temporary, path)
  } finally {
    await handle.close()
    await rm(temporary, { force: true })
  }
}
