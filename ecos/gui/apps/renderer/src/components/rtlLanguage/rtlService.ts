import { readOptionalProjectTextFileTail } from '@/utils/projectFiles'
import IndexWorker from './rtlIndex.worker?worker'
import type { IndexRequest } from './rtlIndex.worker'
import type { RtlAnswer, RtlDocument, RtlQuery } from './rtlTypes'

export interface RtlSources {
  paths: string[]
  defines: string[]
}

export const isRtlSource = (path: string) => /\.s?vh?$/i.test(path)
export const SOURCE_CHAR_LIMIT = 4_000_000
const INDEX_CHAR_LIMIT = 8_000_000
const INDEX_FILE_LIMIT = 2048

type Drafts = ReadonlyMap<string, { dirty: boolean; content: string }>

// Only read paths already listed by the workspace, through the same scoped
// bridge as the editor. A tail would give incorrect line numbers.
export async function readRtlSources(
  paths: readonly string[],
  projectPath: string | undefined,
  cancelled: () => boolean,
) {
  const sources = new Map<string, string>()
  let partial = false
  let remaining = INDEX_CHAR_LIMIT
  const files = [...new Set(paths.filter(isRtlSource))]
  for (let i = 0; i < files.length && !cancelled(); i += 4) {
    if (i >= INDEX_FILE_LIMIT || remaining <= 0) {
      partial = true
      break
    }
    const batch = await Promise.allSettled(
      files.slice(i, i + 4).map((path) =>
        readOptionalProjectTextFileTail(path, Math.min(remaining, SOURCE_CHAR_LIMIT), {
          projectPath,
        }),
      ),
    )
    for (const [offset, result] of batch.entries()) {
      const file = result.status === 'fulfilled' ? result.value : null
      if (!file || file.truncated || file.content.length > remaining) {
        partial = true
        continue
      }
      sources.set(files[i + offset]!, file.content)
      remaining -= file.content.length
    }
  }
  return { sources, partial }
}

export class RtlService {
  private worker?: Worker
  private pending = new Map<
    number,
    { resolve(answer: RtlAnswer): void; reject(reason: Error): void }
  >()
  private id = 0
  private revision = 0
  private snapshot?: Promise<Awaited<ReturnType<typeof readRtlSources>>>
  private indexed: RtlDocument[] = []
  private sourceSet?: RtlSources

  get documents() {
    return this.indexed
  }

  constructor(
    private readonly root: string | undefined,
    private readonly state: (loading: boolean, partial: boolean) => void,
  ) {}

  reset(error?: Error) {
    this.revision++
    this.snapshot = undefined
    this.indexed = []
    this.worker?.terminate()
    this.worker = undefined
    for (const task of this.pending.values()) {
      if (error) task.reject(error)
      else task.resolve({})
    }
    this.pending.clear()
    this.state(false, false)
  }

  private startWorker() {
    const worker = new IndexWorker()
    worker.onmessage = ({ data }: MessageEvent<{ id: number; answer: RtlAnswer }>) => {
      this.pending.get(data.id)?.resolve(data.answer)
      this.pending.delete(data.id)
    }
    worker.onerror = (event) => {
      if (worker === this.worker) {
        this.reset(new Error(event.message || 'RTL indexing failed'))
        this.state(false, true)
      }
    }
    this.worker = worker
    return worker
  }

  async query(
    request: RtlQuery,
    sourceSet: RtlSources,
    drafts: Drafts,
    content: string,
  ): Promise<RtlAnswer> {
    if (sourceSet !== this.sourceSet) {
      this.reset()
      this.sourceSet = sourceSet
    }
    const rev = this.revision
    const inWorkspace = sourceSet.paths.includes(request.path)
    if (inWorkspace && !this.snapshot) {
      this.state(true, false)
      this.snapshot = readRtlSources(
        sourceSet.paths,
        this.root,
        () => rev !== this.revision,
      )
    }
    const documents: RtlDocument[] = []
    // A tab opened from a diagnostic can point outside the active compilation.
    // In that case restrict navigation to that file, never mix RTL revisions.
    if (inWorkspace && this.snapshot) {
      const { sources, partial } = await this.snapshot
      if (rev !== this.revision) return {}
      this.state(false, partial)
      for (const [path, text] of sources) {
        const draft = drafts.get(path)
        documents.push({
          path,
          text: path === request.path ? content : draft?.dirty ? draft.content : text,
        })
      }
      if (!sources.has(request.path))
        documents.push({ path: request.path, text: content })
    } else {
      documents.push({ path: request.path, text: content })
      this.state(false, false)
    }
    const worker = this.worker ?? this.startWorker()
    const task: IndexRequest = { id: ++this.id, request }
    // Worker messages are ordered. Only a change of membership requires
    // sending the whole workspace again, including after a revision switch.
    if (
      documents.length !== this.indexed.length ||
      documents.some(({ path }, i) => path !== this.indexed[i]?.path)
    ) {
      task.documents = documents
      task.defines = [...sourceSet.defines]
    } else {
      const updates = documents.filter(({ text }, i) => text !== this.indexed[i]?.text)
      if (updates.length) task.updates = updates
    }
    this.indexed = documents
    return new Promise<RtlAnswer>((resolve, reject) => {
      this.pending.set(task.id, { resolve, reject })
      try {
        worker.postMessage(task)
      } catch (error) {
        this.reset(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
}
