import { createHash } from 'node:crypto'
import type { BigIntStats } from 'node:fs'
import { open, opendir, stat, lstat, constants } from 'node:fs/promises'
import { join } from 'node:path'
import {
  DEFAULT_RESOLVED_AGENT_PRIORS,
  resolveAgentPriors,
  selectBestAgentPriors,
  type AgentPriorsRuntimeFingerprint,
  type ResolvedAgentPriors,
} from '@ecos/ai-core'
import type { CopilotPriorsStatus } from '@ecos-studio/shared'

interface Options {
  path?: string
  env?: NodeJS.ProcessEnv
  runtime?: () => Promise<AgentPriorsRuntimeFingerprint>
}
const limit = 2 * 1024 * 1024
const maxFiles = 50
const maxDirectoryEntries = 4096
const coarseTimestampMs = 1000n
const fileStamp = (info: BigIntStats) =>
  [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')

async function releaseFiles(path: string) {
  if (!(await stat(path)).isDirectory()) return [path]
  const files: string[] = []
  let scanned = 0
  for await (const entry of await opendir(path)) {
    if (++scanned > maxDirectoryEntries) break
    if (
      entry.isFile() &&
      entry.name.endsWith('.json') &&
      entry.name !== 'index.json' &&
      entry.name !== 'latest.json'
    )
      files.push(join(path, entry.name))
    if (files.length === maxFiles) break
  }
  // Published releases may have identical generated_at values. Give the
  // publisher's current file priority when compatibility and date also tie.
  const latest = join(path, 'latest.json')
  if (
    await lstat(latest).then(
      (item) => item.isFile(),
      () => false,
    )
  )
    files.unshift(latest)
  return files.slice(0, maxFiles)
}
interface CachedPriors {
  stamp: string
  digest: string
  stable: boolean
  data: unknown
}
export class DesktopAgentPriorsLoader {
  private readonly options: Options
  private active = DEFAULT_RESOLVED_AGENT_PRIORS
  private cache = new Map<string, CachedPriors>()
  constructor(options: Options | string = {}) {
    this.options = typeof options === 'string' ? { path: options } : options
  }

  async getActivePriors(
    hint: AgentPriorsRuntimeFingerprint & { path?: string } = {},
  ): Promise<ResolvedAgentPriors> {
    const path =
      hint.path ||
      this.options.path ||
      (this.options.env ?? process.env).ECOS_AGENT_PRIORS_PATH
    if (!path) return (this.active = DEFAULT_RESOLVED_AGENT_PRIORS)
    try {
      const runtime = { ...(await this.options.runtime?.()), ...hint }
      const files = await releaseFiles(path)
      const next = new Map<string, CachedPriors>()
      for (const name of files) {
        try {
          const file = await open(
            name,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          )
          try {
            const info = await file.stat({ bigint: true })
            if (!info.isFile() || info.size > limit) continue
            const stamp = fileStamp(info)
            const cached = this.cache.get(name)
            if (cached?.stable && cached.stamp === stamp) next.set(name, cached)
            else {
              // Equal-size rewrites may alias within one filesystem timestamp tick.
              // Verify content once more after the tick before enabling stat-only hits.
              const stable = BigInt(Date.now()) - info.ctimeMs > coarseTimestampMs
              const size = Number(info.size)
              const bytes = Buffer.alloc(size + 1)
              let offset = 0
              while (offset < bytes.length) {
                const { bytesRead } = await file.read(
                  bytes,
                  offset,
                  bytes.length - offset,
                )
                if (!bytesRead) break
                offset += bytesRead
              }
              if (
                offset !== size ||
                fileStamp(await file.stat({ bigint: true })) !== stamp
              )
                continue
              const digest = createHash('sha256')
                .update(bytes.subarray(0, size))
                .digest('hex')
              next.set(name, {
                stamp,
                digest,
                stable,
                data:
                  cached?.digest === digest
                    ? cached.data
                    : JSON.parse(bytes.toString('utf8', 0, size)),
              })
            }
          } finally {
            await file.close()
          }
        } catch {
          continue
        }
      }
      this.cache = next
      const documents = [...next.values()].map((item) => item.data)
      if (documents.length)
        return (this.active =
          documents.length === 1
            ? resolveAgentPriors(documents[0], runtime)
            : selectBestAgentPriors(documents, runtime))
    } catch {
      this.cache.clear()
    }
    return (this.active = {
      ...DEFAULT_RESOLVED_AGENT_PRIORS,
      warnings: ['无法读取 agent_priors，已采用默认值。'],
    })
  }
  inspectStatus(): CopilotPriorsStatus {
    const { active, generatedAt, sourceReleaseId, matchLevel, fingerprint, warnings } =
      this.active
    return { active, generatedAt, sourceReleaseId, matchLevel, fingerprint, warnings }
  }
}
