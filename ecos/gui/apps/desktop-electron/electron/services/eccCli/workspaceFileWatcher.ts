import { watch, type FSWatcher } from 'chokidar'
import { join } from 'node:path'

export interface OperationFileWatcher {
  close(): Promise<void>
}

export interface WorkspaceOperationFileWatcher extends OperationFileWatcher {
  ready: Promise<void>
}

export interface WorkspaceOperationWatcherOptions {
  projectRoot: string
  workspaceDirectory: string
  debounceMs: number
  onTrigger: () => void
  onError: (error: unknown) => void
}

const PROJECT_FILE_PATTERN = /(^|[\\/])project\.json$/
const FLOW_FILE_PATTERN = /(^|[\\/])flow\.json$/

/**
 * Watch the files that drive a running workspace operation.
 *
 * ECC publishes `project.json` and `home/flow.json` through a same-directory
 * temp file + atomic rename, so the watcher observes the containing
 * directories (non-recursive) and treats `add`/`change`/`unlink` of the
 * target filename as triggers instead of holding the old inode.
 */
export function watchWorkspaceOperationFiles(
  options: WorkspaceOperationWatcherOptions,
): WorkspaceOperationFileWatcher {
  const watchers: FSWatcher[] = [
    watch(options.projectRoot, {
      depth: 0,
      followSymlinks: false,
      ignoreInitial: true,
      persistent: false,
    }),
    watch(join(options.workspaceDirectory, 'home'), {
      depth: 0,
      followSymlinks: false,
      ignoreInitial: true,
      persistent: false,
    }),
  ]
  const logs = watch(join(options.workspaceDirectory, 'log'), {
    depth: 0,
    followSymlinks: false,
    ignoreInitial: true,
    persistent: false,
  })
  watchers.push(logs)
  logs.on('all', (_event, path) => onChange(path, /\.events\.jsonl$/))
  let closed = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const onChange = (path: string, filter: RegExp) => {
    if (closed || !filter.test(path)) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      if (!closed) options.onTrigger()
    }, options.debounceMs)
  }
  watchers[0]!.on('all', (event, path) => {
    if (event === 'addDir' || event === 'unlinkDir') return
    onChange(path, PROJECT_FILE_PATTERN)
  })
  watchers[1]!.on('all', (event, path) => {
    if (event === 'addDir' || event === 'unlinkDir') return
    onChange(path, FLOW_FILE_PATTERN)
  })
  let remaining = watchers.length
  const { promise: ready, resolve: settle } = Promise.withResolvers<void>()
  for (const watcher of watchers) {
    watcher.once('ready', () => {
      if (--remaining === 0) settle()
    })
    watcher.on('error', (error) => {
      settle()
      if (!closed) options.onError(error)
    })
  }
  return {
    ready,
    close: async () => {
      if (closed) return
      closed = true
      settle()
      if (timer) clearTimeout(timer)
      await Promise.all(watchers.map((watcher) => watcher.close()))
    },
  }
}
