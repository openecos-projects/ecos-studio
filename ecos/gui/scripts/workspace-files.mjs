import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const guiRoot = fileURLToPath(new URL('../', import.meta.url))

// Walk the working tree so new files are checked even before they are staged.
function* filesIn(directory) {
  for (const entry of readdirSync(join(guiRoot, directory), { withFileTypes: true })) {
    const path = `${directory}/${entry.name}`
    if (entry.isFile()) {
      yield path
    } else if (entry.isDirectory()) {
      if (entry.name === 'node_modules') continue
      if (/^(apps|packages)\/[^/]+\/(dist|dist-ssr|release|coverage)$/.test(path))
        continue
      if (
        /^apps\/desktop-electron\/resources\/(agent|binaries|oss-cad-suite)$/.test(path)
      )
        continue
      yield* filesIn(path)
    }
  }
}

export const workspaceFiles = [...filesIn('packages'), ...filesIn('apps')].sort()

export function readWorkspaceFile(path) {
  return readFileSync(join(guiRoot, path), 'utf8')
}
