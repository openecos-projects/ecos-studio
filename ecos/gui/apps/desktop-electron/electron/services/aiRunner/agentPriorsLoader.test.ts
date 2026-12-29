import { mkdtemp, writeFile, rm, utimes, open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest'
import { DEFAULT_AGENT_PRIORS_DOCUMENT } from '@ecos/ai-core'
import { DesktopAgentPriorsLoader } from './agentPriorsLoader'
let dir: string
let file: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'priors-'))
  file = join(dir, 'agent_priors.json')
})
afterEach(async () => {
  await rm(dir, { recursive: true })
})
const doc = {
  ...DEFAULT_AGENT_PRIORS_DOCUMENT,
  release_id: 'good',
  fingerprint: {
    ecc_version: '1.2.3',
    build_commit: 'abc',
    pdk_id: 'ics55',
    pdk_version: '2',
  },
}
const runtime = {
  eccVersion: '1.2.3',
  buildCommit: 'abc',
  pdkId: 'ics55',
  pdkVersion: '2',
}
describe('DesktopAgentPriorsLoader', () => {
  it('loads a release from env, caches metadata and reloads on mtime change', async () => {
    const loader = new DesktopAgentPriorsLoader({
      env: { ECOS_AGENT_PRIORS_PATH: file },
      runtime: async () => runtime,
    })
    await writeFile(file, JSON.stringify(doc))
    await loader.getActivePriors()
    expect(loader.inspectStatus()).toMatchObject({
      sourceReleaseId: 'good',
      matchLevel: 'exact',
    })
    await writeFile(file, JSON.stringify({ ...doc, release_id: 'next' }))
    await utimes(file, 100, 100)
    expect((await loader.getActivePriors()).sourceReleaseId).toBe('next')
  })
  it('selects exact releases and ignores corrupt or oversized files', async () => {
    const loader = new DesktopAgentPriorsLoader(dir)
    await writeFile(file, JSON.stringify(doc))
    await writeFile(join(dir, 'bad.json'), '{')
    await writeFile(
      join(dir, 'other.json'),
      JSON.stringify({ ...doc, release_id: 'wrong', fingerprint: { pdk_id: 'abc' } }),
    )
    expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('good')
    for (const data of ['{', JSON.stringify(doc) + ' '.repeat(2097152)]) {
      await writeFile(file, data)
      expect((await loader.getActivePriors({ path: file })).active).toBe(false)
    }
    expect((await loader.getActivePriors({ path: join(dir, 'missing') })).active).toBe(
      false,
    )
  })

  it('refreshes same-stamp releases until stable and then avoids extra reads', async () => {
    const loader = new DesktopAgentPriorsLoader(file)
    await writeFile(file, JSON.stringify({ ...doc, release_id: 'r10' }))
    const handle = await open(file)
    const info = await handle.stat({ bigint: true })
    const proto = Object.getPrototypeOf(handle) as FileHandle
    await handle.close()
    const now = vi.spyOn(Date, 'now').mockReturnValue(Number(info.ctimeMs))
    const sameTimestamp = vi.spyOn(proto, 'stat').mockResolvedValue(info)
    const reads = vi.spyOn(proto, 'read')
    try {
      expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('r10')
      await writeFile(file, JSON.stringify({ ...doc, release_id: 'r11' }))
      expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('r11')
      await writeFile(file, JSON.stringify({ ...doc, release_id: 'r12' }))
      now.mockReturnValue(Number(info.ctimeMs) + 2000)
      expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('r12')
      reads.mockClear()
      expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('r12')
      expect(reads).not.toHaveBeenCalled()
    } finally {
      reads.mockRestore()
      sameTimestamp.mockRestore()
      now.mockRestore()
    }
  })

  it('honours the published latest release on a tie and rediscovers removals', async () => {
    const loader = new DesktopAgentPriorsLoader(dir)
    const latest = join(dir, 'latest.json')
    await writeFile(file, JSON.stringify(doc))
    await writeFile(
      join(dir, 'index.json'),
      JSON.stringify({
        ...doc,
        release_id: 'ignored',
        generated_at: '2099-01-01T00:00:00Z',
      }),
    )
    await writeFile(latest, JSON.stringify({ ...doc, release_id: 'current' }))
    expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('current')
    await rm(latest)
    expect((await loader.getActivePriors(runtime)).sourceReleaseId).toBe('good')
  })
})
