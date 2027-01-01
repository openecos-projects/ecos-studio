import { normalizeGeometryMode } from '@ecos-studio/shared'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, realpath, rename, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { reconcileFlowDocumentText } from './flowStepProjection'
import { isPathWithinRoot } from './pathScope'
import { electronLogger } from './logger'
import { parse } from 'smol-toml'
import { routeMilestones } from './replayRouteNodes'
import { workspaceStepDirectoryName } from './workspaceResourceService'

const MAX_REPLAY_DOCUMENT_BYTES = 16 * 1024 * 1024

class ReplayPathEscapeError extends Error {}

async function inside(root: string, path: string): Promise<string> {
  const resolved = await realpath(path)
  if (!isPathWithinRoot(resolved, root))
    throw new ReplayPathEscapeError('Replay path escapes Workspace')
  return resolved
}

async function readReplayDocument(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
  try {
    const stats = await file.stat()
    if (!stats.isFile()) throw new Error('Replay document is not a regular file')
    const tooLarge = () =>
      new Error(`Replay document exceeds ${MAX_REPLAY_DOCUMENT_BYTES} bytes`)
    if (stats.size > MAX_REPLAY_DOCUMENT_BYTES) throw tooLarge()
    const buffer = Buffer.alloc(stats.size + 1)
    let offset = 0
    while (offset < buffer.length) {
      const { bytesRead } = await file.read(
        buffer,
        offset,
        buffer.length - offset,
        offset,
      )
      if (!bytesRead) return buffer.toString('utf8', 0, offset)
      offset += bytesRead
    }
    if (offset > MAX_REPLAY_DOCUMENT_BYTES) throw tooLarge()
    throw new Error('Replay document grew while being read')
  } finally {
    await file.close()
  }
}

async function readJson(path: string): Promise<unknown> {
  return JSON.parse(await readReplayDocument(path))
}

function record(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![Object.prototype, null].includes(Object.getPrototypeOf(value))
  )
    throw new Error('Invalid Replay document')
  return value as Record<string, unknown>
}

async function publish(path: string, data: unknown): Promise<void> {
  const tmp = `${path}.${randomUUID()}.tmp`
  const file = await open(tmp, 'wx')
  try {
    try {
      await file.writeFile(JSON.stringify(data))
    } finally {
      await file.close()
    }
    await rename(tmp, path)
  } catch (error) {
    await unlink(tmp).catch(() => undefined)
    throw error
  }
}

async function legacyReplayEnabled(root: string, home: string): Promise<boolean> {
  try {
    const path = await inside(root, join(home, 'params.toml'))
    const params = record(parse(await readReplayDocument(path)).params ?? {})
    const mode = normalizeGeometryMode(params)
    // Mirror pre-projection ecc/chipcompiler/replay/settings.py: missing replay config means enabled.
    let enabled = true
    if (params.replay !== undefined) {
      const value = record(params.replay).enabled
      if (value !== undefined && typeof value !== 'boolean')
        throw new Error('Invalid Replay setting')
      enabled = value ?? true
    }
    return enabled && mode !== 'off'
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true
    throw error
  }
}

async function readStepStateNoFollow(
  root: string,
  stepDir: string,
): Promise<Record<string, unknown> | null> {
  try {
    const dirPath = join(root, stepDir)
    const dirStat = await lstat(dirPath)
    if (!dirStat.isDirectory() || dirStat.isSymbolicLink()) return null
    const statePath = join(dirPath, 'state.json')
    const fileStat = await lstat(statePath)
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) return null
    const resolved = await inside(root, statePath)
    const parsed = JSON.parse(await readReplayDocument(resolved))
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null
  } catch {
    return null
  }
}

async function enabledReplayWorkspace(
  workspace: string,
  { reconcileFlow = false }: { reconcileFlow?: boolean } = {},
) {
  const root = await realpath(workspace)
  try {
    const home = await inside(root, join(root, 'home'))
    let flow: Record<string, unknown> = {}
    try {
      const rawFlow = await readReplayDocument(
        await inside(root, join(home, 'flow.json')),
      )
      const parsed = reconcileFlow
        ? await reconcileFlowDocumentText(rawFlow, (dir) =>
            readStepStateNoFollow(root, dir),
          )
        : null
      flow = record(parsed ?? JSON.parse(rawFlow))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    const options = record(flow.options ?? {})
    const projected = record(options.replay ?? {}).enabled
    const mode = normalizeGeometryMode(options)
    const enabled =
      mode !== 'off' &&
      (typeof projected === 'boolean' ? projected : await legacyReplayEnabled(root, home))
    return enabled ? { root, home, flow } : null
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { root, home: join(root, 'home'), flow: {} }
    throw error
  }
}

export async function replaySettings(workspace: string): Promise<{ enabled: boolean }> {
  return { enabled: (await enabledReplayWorkspace(workspace)) !== null }
}

export async function buildReplayCatalog(workspace: string): Promise<string> {
  const context = await enabledReplayWorkspace(workspace, { reconcileFlow: true })
  if (!context) throw new Error('Replay capture is not enabled for this Workspace')
  const { root, home, flow } = context
  if (!Array.isArray(flow.steps) || !flow.steps.length)
    throw new Error('Workspace has no flow steps')
  const steps = await Promise.all(flow.steps.map((raw) => inspectStep(root, raw)))
  if (!steps.some((step) => step.manifest)) {
    const diagnostic = steps.find((step) =>
      step.reason.startsWith('Invalid Replay capture'),
    )?.reason
    throw new Error(
      diagnostic
        ? `No Replay data. ${diagnostic}`
        : 'No Replay data. Enable capture, then rerun the flow.',
    )
  }
  const path = join(home, 'replay-view.json')
  await publish(path, { schema: 'ecos.replay.catalog.v1', workspace: root, steps })
  return path
}

async function inspectStep(root: string, raw: unknown) {
  const step = record(raw)
  if (typeof step.name !== 'string' || typeof step.tool !== 'string')
    throw new Error('Invalid flow step')
  if (!/^(?:[\w -]+|lec@[\w-]+)$/.test(step.name) || !/^[\w-]+$/.test(step.tool))
    throw new Error('Invalid flow step identity')
  if (['Ongoing', 'Running'].includes(String(step.state)))
    throw new Error('Replay is available after the flow stops')
  const folder =
    step.directory === undefined
      ? workspaceStepDirectoryName(step.name, step.tool)
      : step.directory
  if (
    typeof folder !== 'string' ||
    !folder ||
    folder === '.' ||
    folder === '..' ||
    /[/\\:]/.test(folder) ||
    folder.includes('\0')
  )
    throw new Error('Invalid flow step directory')
  const base = join(root, folder)
  const runtime =
    typeof step.runtime === 'string' ? step.runtime.split(':').map(Number) : []
  const elapsed = step.resource_observation
    ? record(step.resource_observation).elapsed_seconds
    : undefined
  const seconds =
    typeof elapsed === 'number' && Number.isFinite(elapsed) && elapsed >= 0
      ? elapsed
      : runtime.length === 3 && runtime.every(Number.isFinite)
        ? runtime[0]! * 3600 + runtime[1]! * 60 + runtime[2]!
        : 0
  const entry: {
    name: string
    seconds: number
    manifest?: string
    reason: string
    metrics: unknown[]
    nodes: { seconds: number; label: string; sequence?: number }[]
  } = {
    name: step.name,
    seconds: Math.max(0, seconds),
    reason: 'No Replay capture for this run',
    metrics: [],
    nodes: [],
  }
  if (step.state === 'Success' || step.state === 'Incomplete') {
    try {
      const captureRoot = await inside(root, join(base, 'output/geometry/replay'))
      const pointer = record(
        await readJson(await inside(captureRoot, join(captureRoot, 'manifest.json'))),
      )
      if (
        (pointer.schema === 'ecos.replay.v1' || pointer.schema === 'ecos.replay.v2') &&
        (pointer.status === 'complete' || pointer.status === 'diagnostic_only') &&
        typeof pointer.manifest === 'string'
      ) {
        const path = await inside(captureRoot, join(captureRoot, pointer.manifest))
        const manifest = record(await readJson(path))
        if (
          manifest.attempt_id !== pointer.attempt_id ||
          manifest.status !== pointer.status ||
          (manifest.status === 'complete' && step.state !== 'Success') ||
          (manifest.status === 'diagnostic_only' &&
            (manifest.diagnostic_only !== true ||
              manifest.flow_state !== 'Incomplete' ||
              step.state !== 'Incomplete')) ||
          manifest.schema !== pointer.schema
        )
          throw new Error('Replay attempt mismatch')
        if (
          typeof manifest.duration_ns !== 'number' ||
          !Number.isFinite(manifest.duration_ns) ||
          manifest.duration_ns < 0
        )
          throw new Error('Invalid Replay duration')
        let nodes: typeof entry.nodes = []
        if (!Array.isArray(manifest.frames)) throw new Error('Invalid Replay frames')
        let last = ''
        for (const item of manifest.frames) {
          const frame = record(item)
          if (
            typeof frame.subflow !== 'string' ||
            typeof frame.elapsed_ns !== 'number' ||
            !Number.isFinite(frame.elapsed_ns) ||
            frame.elapsed_ns < 0 ||
            frame.elapsed_ns > manifest.duration_ns
          )
            throw new Error('Invalid Replay timeline')
          if (frame.subflow !== last)
            nodes.push({ seconds: frame.elapsed_ns / 1e9, label: frame.subflow })
          last = frame.subflow
        }
        if (Array.isArray(manifest.subflow_timing) && manifest.subflow_timing.length) {
          nodes = manifest.subflow_timing.map((item) => {
            const timing = record(item)
            if (
              typeof timing.name !== 'string' ||
              typeof timing.start_ns !== 'number' ||
              typeof timing.end_ns !== 'number' ||
              !Number.isFinite(timing.end_ns) ||
              !Number.isFinite(timing.start_ns) ||
              timing.start_ns < 0 ||
              timing.end_ns < timing.start_ns ||
              timing.end_ns > Number(manifest.duration_ns)
            )
              throw new Error('Invalid Replay subflow timing')
            const duration = (timing.end_ns - timing.start_ns) / 1e9
            return {
              seconds: timing.end_ns / 1e9,
              label: `${timing.name} · ${duration.toFixed(3)}s`,
            }
          })
        }
        nodes.push(...routeMilestones(manifest.frames))
        nodes.sort((a, b) => a.seconds - b.seconds)
        return {
          ...entry,
          manifest: path,
          seconds: manifest.duration_ns / 1e9,
          reason: '',
          nodes,
          metrics: Array.isArray(manifest.result_metrics) ? manifest.result_metrics : [],
        }
      } else
        entry.reason =
          typeof pointer.reason === 'string'
            ? pointer.reason
            : `Replay ${String(pointer.status)}`
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        const detail =
          error instanceof SyntaxError
            ? 'Malformed JSON'
            : String(error instanceof Error ? error.message : error).slice(0, 160)
        entry.reason = `Invalid Replay capture for ${step.name}: ${detail}`
      }
    }
    try {
      const metrics = record(
        await readJson(await inside(root, join(base, 'analysis/qor_metrics.json'))),
      )
      if (Array.isArray(metrics.metrics)) entry.metrics = metrics.metrics
    } catch (error) {
      if (error instanceof ReplayPathEscapeError) throw error
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        electronLogger.warn(
          `Ignoring unreadable or malformed QoR metrics for ${step.name}`,
          error,
        )
      }
    }
  }
  return entry
}
