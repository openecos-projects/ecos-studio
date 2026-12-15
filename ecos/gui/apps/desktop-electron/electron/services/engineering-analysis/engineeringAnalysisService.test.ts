import { mkdir, readdir, symlink, truncate } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { fixture } from './fixture'
import { readEngineeringAnalysis } from './engineeringAnalysisService'

it('returns empty sections without creating anything in an unrun workspace', async (ctx) => {
  const { read, workspacePath } = await fixture(ctx)
  expect(await read()).toMatchObject({
    workspacePath,
    timing: {
      available: false,
      stepId: null,
      loadedCorners: [],
      cts: { available: false },
    },
    physical: { available: false, sourceStepId: null },
    verification: {
      drc: { available: false },
      antenna: { available: false },
      lvs: { available: false },
      lec: { available: false, status: 'not-run', sourceKind: 'none' },
    },
    power: {
      power: { available: false },
      emir: { available: false },
      rcx: { available: false },
    },
  })
  expect(await readdir(workspacePath)).toEqual([])
})

it('rejects invalid IPC inputs and roots outside the registered window', async (ctx) => {
  const { workspacePath } = await fixture(ctx)
  const other = join(workspacePath, 'other')
  await mkdir(other)
  for (const request of [
    null,
    {},
    { workspacePath, domain: 'network' },
    { workspacePath, domain: null },
    { workspacePath: '..' },
  ]) {
    await expect(readEngineeringAnalysis(request, workspacePath)).rejects.toThrow(
      'Invalid engineering analysis request',
    )
  }
  await expect(
    readEngineeringAnalysis({ workspacePath: other }, workspacePath),
  ).rejects.toThrow('outside the active window scope')
})

it('ignores symlinks, unsafe corner paths, oversized files and malformed JSON', async (ctx) => {
  const { put, read, workspacePath } = await fixture(ctx)
  const secret = await put('../outside/qor_summary.json', {
    summary: { setup: { wns: 123 } },
    drc: { number: 50 },
  })
  await put('sta_ecc/feature/sta.step.json', {
    sta: { loaded_corners: ['../../../outside', 'linked', 'safe'] },
  })
  await symlink(
    join(workspacePath, '../outside'),
    join(workspacePath, 'sta_ecc/feature/linked'),
    'dir',
  )
  await put('sta_ecc/feature/safe/qor_summary.json', '{"summary":')
  await mkdir(join(workspacePath, 'drc_ecc/feature'), { recursive: true })
  await symlink(secret, join(workspacePath, 'drc_ecc/feature/drc.step.json'))
  await truncate(
    await put('emir_ecc/report/ir.rpt', '1.0 1.2 VDD (1,2) MET1\n'),
    9 * 1024 * 1024,
  )
  const before = await readdir(workspacePath, { recursive: true })
  const result = await read('all')
  expect(result.timing?.loadedCorners).toEqual(['linked', 'safe'])
  expect(result.timing?.corners.every((c) => c.setup.wnsNs === null)).toBe(true)
  expect(result.verification?.drc.available).toBe(false)
  expect(result.power?.emir.available).toBe(false)
  expect(await readdir(workspacePath, { recursive: true })).toEqual(before)
})
