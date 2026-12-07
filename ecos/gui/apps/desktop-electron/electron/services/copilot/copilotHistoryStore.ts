import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import type { CopilotStoredTurn } from '@ecos-studio/shared'
import { redactValue } from './copilotRedaction'

const MAX_WORKSPACES = 20
const MAX_TURNS = 40
type WorkspaceHistory = [string, CopilotStoredTurn[]]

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

  get(workspace: string): Promise<CopilotStoredTurn[]> {
    return this.queue.then(async () => {
      const key = workspaceKey(workspace)
      return (await this.read()).find(([id]) => id === key)?.[1] ?? []
    })
  }

  append(workspace: string, turn: CopilotStoredTurn): Promise<void> {
    return this.update((entries, key) => {
      const turns = entries.find(([id]) => id === key)?.[1] ?? []
      const sanitized: CopilotStoredTurn = JSON.parse(
        JSON.stringify(redactValue(turn, null), stripImages),
      )
      return [
        ...entries.filter(([id]) => id !== key).slice(-(MAX_WORKSPACES - 1)),
        [key, [...turns.slice(-(MAX_TURNS - 1)), sanitized]],
      ]
    }, workspace)
  }

  clear(workspace: string): Promise<void> {
    return this.update((entries, key) => entries.filter(([id]) => id !== key), workspace)
  }

  private async read(): Promise<WorkspaceHistory[]> {
    try {
      const data: unknown = JSON.parse(await readFile(this.path, 'utf8'))
      if (!Array.isArray(data)) return []
      return data
        .filter(
          (entry): entry is WorkspaceHistory =>
            Array.isArray(entry) &&
            typeof entry[0] === 'string' &&
            Array.isArray(entry[1]),
        )
        .slice(-MAX_WORKSPACES)
        .map(([key, turns]) => [key, turns.slice(-MAX_TURNS)])
    } catch (error) {
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' ||
        error instanceof SyntaxError
      )
        return []
      throw error
    }
  }

  private update(
    apply: (entries: WorkspaceHistory[], key: string) => WorkspaceHistory[],
    workspace: string,
  ): Promise<void> {
    const operation = this.queue.then(async () => {
      const entries = apply(await this.read(), workspaceKey(workspace))
      await mkdir(this.userData, { recursive: true })
      const temp = join(this.userData, `copilot-history-${randomUUID()}.tmp`)
      try {
        await writeFile(temp, JSON.stringify(entries), { mode: 0o600, flag: 'wx' })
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
