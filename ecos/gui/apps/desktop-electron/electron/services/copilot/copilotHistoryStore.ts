import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import type { CopilotStoredTurn, CopilotThread } from '@ecos-studio/shared'
import { redactSecrets, redactValue } from './copilotRedaction'

const MAX_WORKSPACES = 20
const MAX_TURNS = 40
type Thread = CopilotThread & { turns: CopilotStoredTurn[] }
type WorkspaceHistory = [string, Thread[]]
const initial = (): Thread => ({ id: 'default', title: '默认对话', turns: [] })

function workspaceKey(path: string): string {
  // Callers authorize and canonicalize the directory before using the store.
  // The lookup key need not publish the original directory name.
  return createHash('sha256').update(normalize(path)).digest('hex')
}

function stripImages(name: string, value: unknown): unknown {
  if (name.toLowerCase() === 'dataurl') return undefined
  if (typeof value === 'string' && /^data:image\//i.test(value)) return undefined
  return value
}

export class CopilotHistoryStore {
  private readonly path: string
  private queue: Promise<unknown> = Promise.resolve()

  constructor(private readonly userData: string) {
    this.path = join(userData, 'copilot-history.json')
  }

  get(workspace: string) {
    return this.getThread(workspace, 'default')
  }
  private async threads(workspace: string) {
    // Reads can also move a corrupt file; serialize them with atomic replacements.
    const operation = this.queue.then(() => this.read())
    this.queue = operation.then(
      () => undefined,
      () => undefined,
    )
    return (
      (await operation).find(([id]) => id === workspaceKey(workspace))?.[1] ?? [initial()]
    )
  }
  async listThreads(workspace: string): Promise<CopilotThread[]> {
    return (await this.threads(workspace)).map(({ id, title }) => ({ id, title }))
  }
  async getThread(workspace: string, threadId: string) {
    return (await this.threads(workspace)).find((t) => t.id === threadId)?.turns ?? []
  }
  async createThread(workspace: string, title?: string): Promise<CopilotThread> {
    const id = randomUUID()
    const thread = {
      id,
      title: redactSecrets(title?.trim() || '新对话', null).slice(0, 120),
    }
    await this.update((threads) => {
      if (threads.length >= 50) throw Error('每个工作区最多保留 50 个对话。')
      threads.push({ ...thread, turns: [] })
    }, workspace)
    return thread
  }
  deleteThread(workspace: string, threadId: string) {
    return this.update((threads) => {
      const index = threads.findIndex((t) => t.id === threadId)
      if (index < 0) return
      if (threadId === 'default') threads[index] = initial()
      else threads.splice(index, 1)
    }, workspace)
  }
  append(workspace: string, turn: CopilotStoredTurn, threadId = 'default') {
    return this.update((threads) => {
      const thread = threads.find((t) => t.id === threadId)
      if (!thread) throw Error('Unknown Copilot thread.')
      const sanitized: CopilotStoredTurn = JSON.parse(
        JSON.stringify(redactValue(turn, null), stripImages),
      )
      thread.turns = [...thread.turns.slice(-(MAX_TURNS - 1)), sanitized]
    }, workspace)
  }
  clear(workspace: string, threadId?: string) {
    return this.update((threads) => {
      if (threadId === undefined) threads.length = 0
      else for (const t of threads) if (t.id === threadId) t.turns = []
    }, workspace)
  }
  private async read(): Promise<WorkspaceHistory[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      if (!Array.isArray(data)) throw new SyntaxError('Invalid Copilot history')
      const entries: WorkspaceHistory[] = []
      for (const entry of data.slice(-MAX_WORKSPACES)) {
        if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue
        // Legacy records stored an array of turns directly at index 1.
        if (Array.isArray(entry[1])) {
          entries.push([entry[0], [{ ...initial(), turns: entry[1].slice(-MAX_TURNS) }]])
        } else if (Array.isArray(entry[1]?.threads)) {
          const threads: Thread[] = entry[1].threads
            .filter(
              (t: Thread) =>
                typeof t?.id === 'string' &&
                typeof t.title === 'string' &&
                Array.isArray(t.turns),
            )
            .slice(0, 50)
          if (!threads.some((t) => t.id === 'default')) threads.unshift(initial())
          entries.push([entry[0], threads])
        }
      }
      return entries
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      if (error instanceof SyntaxError) {
        await rename(
          this.path,
          join(this.userData, `copilot-history.corrupt.${Date.now()}.json`),
        )
        return []
      }
      throw error
    }
  }

  private update(apply: (threads: Thread[]) => void, workspace: string): Promise<void> {
    const operation = this.queue.then(async () => {
      const current = await this.read()
      const key = workspaceKey(workspace)
      const threads = current.find(([id]) => id === key)?.[1] ?? [initial()]
      apply(threads)
      const entries = current.filter(([id]) => id !== key)
      if (threads.length) entries.push([key, threads])
      const data = entries
        .slice(-MAX_WORKSPACES)
        .map(([id, threads]) => [id, { threads }])
      await mkdir(this.userData, { recursive: true })
      const temp = join(this.userData, `copilot-history-${randomUUID()}.tmp`)
      try {
        await writeFile(temp, JSON.stringify(data), { mode: 0o600, flag: 'wx' })
        if (process.platform !== 'win32') await chmod(temp, 0o600)
        await rename(temp, this.path)
      } finally {
        await rm(temp, { force: true })
      }
    })
    this.queue = operation.catch(() => undefined)
    return operation
  }
}
