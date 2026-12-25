import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'

async function exists(path: string, kind: 'file' | 'directory') {
  try {
    const info = await lstat(path)
    return kind === 'file' ? info.isFile() : info.isDirectory()
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return false
    throw err
  }
}

// Only descend into the CLI project the user just chose. Direct workspaces
// can also have ecc-fe.toml and must continue to open as-is.
export async function frontendProjectRuns(root: string): Promise<string[] | null> {
  if (
    !(await exists(join(root, 'ecc-fe.toml'), 'file')) ||
    (await exists(join(root, 'home'), 'directory')) ||
    !(await exists(join(root, '.ecc-fe'), 'directory')) ||
    !(await exists(join(root, '.ecc-fe', 'template'), 'directory'))
  )
    return null
  const runs = join(root, 'runs')
  if (!(await exists(runs, 'directory'))) return []
  const choices: string[] = []
  for (const entry of await readdir(runs, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(entry.name))
      continue
    const path = join(runs, entry.name)
    const home = join(path, 'home')
    if (
      (await exists(home, 'directory')) &&
      (await exists(join(home, 'parameters.json'), 'file')) &&
      (await exists(join(home, 'flow.json'), 'file'))
    )
      choices.push(path)
  }
  return choices.sort()
}

// Report contents are opened on demand via the existing scoped project reader.
export async function reviewHistory(root: string) {
  const runs = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const match = /^(review\.[a-z_]+)-[a-z0-9_]+$/.exec(entry.name)
    if (!match) continue
    const dir = join(root, entry.name, 'review_fe')
    if (
      !(await exists(dir, 'directory')) ||
      !(await exists(join(dir, 'report'), 'directory'))
    )
      continue
    const path = join(dir, 'report', 'selected_review.json')
    try {
      const file = await lstat(path)
      if (file.isFile()) runs.push({ step: match[1], path, modified: file.mtimeMs })
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err
    }
  }
  return runs.sort((a, b) => b.modified - a.modified || b.path.localeCompare(a.path))
}
