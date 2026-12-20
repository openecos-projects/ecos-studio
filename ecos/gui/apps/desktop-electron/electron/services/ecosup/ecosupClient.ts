import { spawn } from 'node:child_process'
import type { EcosupEvent, EcosupRequest } from '@ecos-studio/shared'

export type EngineEvent = Exclude<EcosupEvent, { event: 'missing' | 'state' }>
type Complete = Extract<EngineEvent, { event: 'complete' }>
export class EcosupCancelledError extends Error {
  constructor() {
    super('ecosup aborted')
    this.name = 'EcosupCancelledError'
  }
}

function validBytes(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
}

function validComponents(value: unknown) {
  return (
    Array.isArray(value) &&
    value.every(
      (item) =>
        typeof item?.id === 'string' &&
        (item.action === 'download' || item.action === 'reuse') &&
        validBytes(item.bytes),
    ) &&
    new Set(value.map((item) => item.id)).size === value.length
  )
}

export function parseEvent(line: string): EngineEvent {
  const data = JSON.parse(line)
  const fields: Record<string, string[]> = {
    plan: ['snapshot_digest'],
    download_progress: ['component_id', 'mirror_id'],
    stage: ['component_id', 'phase'],
    mirror_switch: ['from_mirror', 'to_mirror', 'reason', 'component_id'],
    error: ['message', 'code'],
    complete: [],
  }
  const numbers: Record<string, string[]> = {
    plan: [
      'download_bytes',
      'reused_bytes',
      'required_disk_bytes',
      'available_disk_bytes',
    ],
    download_progress: ['downloaded_bytes', 'total_bytes', 'speed_bps'],
  }
  if (
    data?.protocol_version !== 1 ||
    typeof data.event !== 'string' ||
    !Object.hasOwn(fields, data.event) ||
    fields[data.event].some((key) => typeof data[key] !== 'string') ||
    numbers[data.event]?.some((key) => !Number.isFinite(data[key]) || data[key] < 0) ||
    (data.event === 'complete' && data.ok !== true) ||
    (data.event === 'plan' &&
      (!/^[a-f0-9]{64}$/.test(data.snapshot_digest) ||
        (data.disk_ok !== undefined && typeof data.disk_ok !== 'boolean') ||
        (data.cache_available_bytes !== undefined &&
          !validBytes(data.cache_available_bytes)) ||
        (data.components !== undefined && !validComponents(data.components)))) ||
    (data.event === 'download_progress' && typeof data.resumed !== 'boolean') ||
    (data.event === 'error' &&
      (typeof data.recoverable !== 'boolean' ||
        typeof data.previous_active_preserved !== 'boolean' ||
        (data.taxonomy_code !== undefined && typeof data.taxonomy_code !== 'string') ||
        (data.previous_active_state !== undefined &&
          !['preserved', 'replaced', 'restored', 'absent', 'unknown'].includes(
            data.previous_active_state,
          ))))
  )
    throw new Error('Invalid ecosup protocol v1 event')
  return data
}

export function installFlags(
  request: Extract<EcosupRequest, { action: 'resolve' | 'install' }>,
) {
  return [
    ...(request.withAgent ? ['--with-agent'] : []),
    ...(request.withCpuSim ? ['--with-cpu-sim'] : []),
  ]
}

export class EcosupClient {
  constructor(
    readonly executable: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}
  run(
    args: string[],
    publish: (event: EngineEvent) => void,
    signal?: AbortSignal,
    expectedSnapshot?: string,
  ): Promise<Complete> {
    if (signal?.aborted) return Promise.reject(new EcosupCancelledError())
    return new Promise((resolve, reject) => {
      const child = spawn(this.executable, ['--json', ...args], {
        env: this.env,
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
        timeout: 60 * 60 * 1000,
      })
      let buffer = '',
        diagnostics = ''
      let failure: Error | undefined
      let complete: Complete | undefined
      let plan: Extract<EngineEvent, { event: 'plan' }> | undefined
      function consume(line: string) {
        if (failure) return
        try {
          if (complete) throw new Error('Unexpected output after ecosup completion')
          const event = parseEvent(line)
          if (
            expectedSnapshot &&
            (event.event === 'plan' || event.event === 'complete') &&
            event.snapshot_digest !== expectedSnapshot
          )
            throw new Error('Snapshot changed after preview')
          if (event.event === 'error')
            failure = Object.assign(new Error(event.code + ' ' + event.message), {
              code: event.code,
              previousActivePreserved: event.previous_active_preserved,
              previousActiveState: event.previous_active_state,
              taxonomyCode: event.taxonomy_code,
            })
          if (event.event === 'plan') plan = event
          if (event.event === 'complete') complete = event
          publish(event)
        } catch (error) {
          failure = error instanceof Error ? error : new Error(String(error))
          child.kill()
        }
      }
      child.stderr.setEncoding('utf8').on('data', (chunk) => {
        diagnostics = (diagnostics + chunk).slice(-8192)
      })
      child.stdout.setEncoding('utf8').on('data', (chunk) => {
        buffer += chunk
        let end: number
        while ((end = buffer.indexOf('\n')) !== -1) {
          consume(buffer.slice(0, end))
          buffer = buffer.slice(end + 1)
        }
        if (buffer.length > 4 * 1024 * 1024) {
          failure = new Error('Oversized ecosup event')
          child.kill()
          buffer = ''
        }
      })
      child.once('error', (error) => {
        failure ??= error
      })
      child.once('close', (code) => {
        if (buffer) consume(buffer)
        if (signal?.aborted) reject(new EcosupCancelledError())
        else if (failure) reject(failure)
        else if (code !== 0)
          reject(new Error(diagnostics || 'ecosup exited with status ' + code))
        else if (complete) resolve(complete)
        else if (plan && args.includes('resolve'))
          resolve({
            protocol_version: 1,
            event: 'complete',
            ok: true,
            snapshot_digest: plan.snapshot_digest,
          })
        else reject(new Error('Incomplete ecosup response'))
      })
    })
  }
}
