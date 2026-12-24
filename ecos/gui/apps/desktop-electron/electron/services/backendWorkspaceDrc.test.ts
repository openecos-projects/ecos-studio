import { symlink, unlink, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'
import { expect, it, type TestContext } from 'vitest'
import { fixture } from './engineering-analysis/fixture'
import { enrichDrcPreview } from './backendWorkspaceDrc'

async function setup(ctx: TestContext) {
  const { put, read, workspacePath } = await fixture(ctx)
  const feature = '14_drc_ecc/feature/'
  await put(feature + 'drc.step.json', {
    drc: {
      number: 1185,
      distribution: {
        metal_short: { layers: { MET4: { number: 712 }, MET2: { number: 473 } } },
      },
    },
  })
  await put(feature + 'drc.db.json', { 'Design Layout': { design_dbu: 1000 } })
  const json = JSON.stringify(
    Array.from({ length: 1185 }, (_, i) => ({
      type: 'metal_short',
      shape: [1000, 2000, 3000, 4000, i < 712 ? 'MET4' : 'MET2'],
      net: ['n' + i],
    })),
  )
  const path = workspacePath + '/' + feature + 'drc_violations.json.gz'
  const snapshot = await read('verification')
  return { snapshot, json, path, put }
}

it('recovers ECC violation_map coordinates and later rule/layer buckets', async (ctx) => {
  const { snapshot, json, path } = await setup(ctx)
  await writeFile(path, gzipSync(json))
  await enrichDrcPreview(snapshot)
  const drc = snapshot.verification!.drc
  expect(drc.violationsTruncated).toBe(false)
  const rows = drc.violations.filter(
    (v) => v.rule === 'metal_short' && v.layer === 'MET2',
  )
  expect(rows).toHaveLength(473)
  expect(rows[0]).toMatchObject({ nets: ['n712'], bboxUm: [1, 2, 3, 4] })
})
it('preserves the matrix on missing, corrupt, oversized, stale or linked details', async (ctx) => {
  const { snapshot, json, path, put } = await setup(ctx)
  for (const payload of [
    null,
    Buffer.from('invalid'),
    gzipSync(json + ' '.repeat(8 * 1024 * 1024)),
    gzipSync('[]'),
  ]) {
    if (payload) await writeFile(path, payload)
    await enrichDrcPreview(snapshot)
    expect(snapshot.verification!.drc.violations).toEqual([])
  }
  const linked = await put('other', '')
  await writeFile(linked, gzipSync(json))
  await unlink(path)
  await symlink(linked, path)
  await enrichDrcPreview(snapshot)
  expect(snapshot.verification!.drc.totalViolations).toBe(1185)
  expect(snapshot.verification!.drc.violations).toEqual([])
})
