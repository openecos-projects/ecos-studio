import { open, opendir, stat, constants } from 'node:fs/promises'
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
export class DesktopAgentPriorsLoader {
  private readonly options: Options
  private active = DEFAULT_RESOLVED_AGENT_PRIORS
  private cache = new Map<string, { stamp: string; data: unknown }>()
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
      const files: string[] = []
      if ((await stat(path)).isDirectory()) {
        for await (const entry of await opendir(path)) {
          if (entry.isFile() && entry.name.endsWith('.json'))
            files.push(join(path, entry.name))
          if (files.length === 50) break
        }
      } else files.push(path)
      const next = new Map<string, { stamp: string; data: unknown }>()
      for (const name of files) {
        try {
          const file = await open(
            name,
            constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
          )
          try {
            const info = await file.stat()
            if (!info.isFile() || info.size > limit) continue
            const stamp = [info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':')
            const cached = this.cache.get(name)
            if (cached?.stamp === stamp) next.set(name, cached)
            else {
              const bytes = Buffer.alloc(info.size + 1)
              const { bytesRead } = await file.read(bytes)
              if (bytesRead === info.size)
                next.set(name, {
                  stamp,
                  data: JSON.parse(bytes.toString('utf8', 0, bytesRead)),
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
