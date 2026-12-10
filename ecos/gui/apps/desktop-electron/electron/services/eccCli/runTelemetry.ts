import { constants } from 'node:fs'
import { open, readdir, realpath, stat } from 'node:fs/promises'
import { join } from 'node:path'
import {
  parsePersistedStepFailure,
  type WorkspaceStepDetail,
  type EccRuntimeOperation,
} from '@ecos-studio/shared'

type EccEngineeringSubflowStep = WorkspaceStepDetail['subflow']['steps'][number]
interface Telemetry {
  stages: Map<string, Map<string, EccEngineeringSubflowStep>>
  progress?: EccRuntimeOperation['liveProgress']
  failure?: NonNullable<EccRuntimeOperation['error']>
}

type ProgressNotice = {
  step: string
  phase: string
  message: string
  data: Record<string, unknown>
}
function consume(
  line: Buffer,
  run: string,
  result: Telemetry,
  onProgress?: (notice: ProgressNotice) => void,
) {
  let event
  try {
    event = JSON.parse(line.toString())
  } catch {
    return
  }
  if (
    event?.schema_version !== 1 ||
    event.run_id !== run ||
    typeof event.step !== 'string' ||
    event.step.length > 256 ||
    !event.data ||
    typeof event.data !== 'object' ||
    Array.isArray(event.data)
  )
    return
  const data = event.data
  if (event.event === 'step.finished' && event.level !== 'warning' && data.failure) {
    const raw = data.failure
    const failure = parsePersistedStepFailure({
      ...raw,
      kind: raw.kind ?? raw.code,
      message: raw.message ?? raw.summary,
      summary: raw.summary ?? raw.message,
    })
    if (failure)
      result.failure ??= {
        ...failure,
        code: failure.code ?? failure.kind,
        step: event.step,
      }
  }
  if (!['stage.updated', 'step.progress', 'step.notice'].includes(event.event)) return
  if (typeof event.message === 'string') {
    const metrics = Object.fromEntries(
      ['elapsed_s', 'iteration', 'hpwl', 'overflow']
        .filter((key) => typeof data[key] === 'number')
        .map((key) => [key, data[key]]),
    )
    result.progress = { step: event.step, message: event.message, metrics }
    onProgress?.({ step: event.step, phase: event.event, message: event.message, data })
  }
  if (
    event.event !== 'stage.updated' ||
    typeof data.name !== 'string' ||
    data.name.length > 512 ||
    typeof data.state !== 'string' ||
    data.state.length > 64
  )
    return
  const key = event.step.toLowerCase()
  const stages = result.stages.get(key) ?? new Map()
  if (result.stages.size >= 256 && !result.stages.has(key)) return
  if (stages.size >= 512 && !stages.has(data.name)) return
  stages.set(data.name, {
    name: data.name,
    state: data.state,
    ...(typeof data.runtime === 'string' ? { runtime: data.runtime.slice(0, 64) } : {}),
    ...(typeof data['peak memory (mb)'] === 'number'
      ? { peakMemoryMb: data['peak memory (mb)'] }
      : {}),
  })
  result.stages.set(key, stages)
}

export class RunTelemetryTail {
  private offset = 0
  private inode = -1
  private partial: Buffer = Buffer.alloc(0)
  private dropping = false
  private result: Telemetry = { stages: new Map() }
  private pending?: Promise<Telemetry>

  constructor(
    private directory: string,
    private run: string,
    private onProgress?: (notice: ProgressNotice) => void,
  ) {}

  read() {
    return (this.pending ??= this.advance().finally(() => {
      this.pending = undefined
    }))
  }

  private async advance() {
    if (!/^[\w.-]+$/.test(this.run)) return this.result
    const log = join(this.directory, 'log')
    if (
      (await realpath(log).catch(() => '')) !==
      join(await realpath(this.directory).catch(() => ''), 'log')
    )
      return this.result
    const file = await open(
      join(log, this.run + '.events.jsonl'),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    ).catch(() => null)
    if (!file) return this.result
    try {
      const info = await file.stat()
      if (!info.isFile()) return this.result
      if (info.ino !== this.inode || info.size < this.offset) {
        this.inode = info.ino
        this.offset = 0
        this.partial = Buffer.alloc(0)
        this.dropping = false
        this.result = { stages: new Map() }
      }
      const buffer = Buffer.allocUnsafe(64 * 1024)
      while (this.offset < info.size) {
        const { bytesRead } = await file.read(
          buffer,
          0,
          Math.min(buffer.length, info.size - this.offset),
          this.offset,
        )
        if (!bytesRead) break
        this.offset += bytesRead
        const data = Buffer.concat([this.partial, buffer.subarray(0, bytesRead)])
        let start = 0
        let end
        while ((end = data.indexOf(10, start)) >= 0) {
          if (!this.dropping && end - start <= buffer.length)
            consume(data.subarray(start, end), this.run, this.result, this.onProgress)
          this.dropping = false
          start = end + 1
        }
        this.dropping ||= data.length - start > buffer.length
        this.partial = this.dropping ? Buffer.alloc(0) : data.subarray(start)
      }
    } finally {
      await file.close()
    }
    return this.result
  }
}

const recent = new Map<string, RunTelemetryTail>()
export async function latestStages(directory: string, step: string) {
  const log = join(await realpath(directory), 'log')
  if ((await realpath(log).catch(() => '')) !== log) return []
  let latest = ''
  let time = -Infinity
  for (const f of await readdir(log, { withFileTypes: true })) {
    if (!f.isFile() || !f.name.endsWith('.events.jsonl')) continue
    const t = (await stat(join(log, f.name)).catch(() => null))?.mtimeMs
    if (t !== undefined && t > time) {
      time = t
      latest = f.name
    }
  }
  if (!latest) return []
  const key = join(log, latest)
  let tail = recent.get(key)
  if (!tail) {
    if (recent.size >= 16) recent.delete(recent.keys().next().value!)
    tail = new RunTelemetryTail(directory, latest.slice(0, -'.events.jsonl'.length))
    recent.set(key, tail)
  }
  return [...((await tail.read()).stages.get(step.toLowerCase())?.values() ?? [])]
}
