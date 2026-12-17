import { mkdtemp, writeFile, rm, utimes } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it, expect, afterEach, beforeEach } from 'vitest'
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
})
