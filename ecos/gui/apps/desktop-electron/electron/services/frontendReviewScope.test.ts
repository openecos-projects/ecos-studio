import { describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { createReviewDoctor, createReviewScopeReader } from './frontendReviewScope'

vi.mock('node:child_process', () => ({ execFile: vi.fn() }))

const root = '/workspace/rtl design'
const scope = {
  checks: { timing: { status: 'violated' } },
  outcomes: { timing: 'violations' },
}
const read = createReviewScopeReader({}, async () => ({ ECOS_FE_CLI: '/managed/ecc-fe' }))

function respond(fields: Record<string, unknown>, code = 0) {
  const stdout = JSON.stringify({
    records: [{ kind: 'frontend_qor', workspace: root, review_scope: scope, ...fields }],
  })
  vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
    const callback = args[args.length - 1] as (error: unknown, value: unknown) => void
    callback(code ? { code, stdout } : null, { stdout })
    return {} as ReturnType<typeof execFile>
  })
}

describe('ECC-FE review scope', () => {
  it('asks the managed CLI for Review diagnostics, including unavailable tools', async () => {
    const doctor = createReviewDoctor({}, async () => ({
      ECOS_FE_CLI: '/managed/ecc-fe',
    }))
    respond({ kind: 'doctor_check', check: 'sta', status: 'fail' }, 1)
    expect(await doctor(root)).toMatchObject([{ check: 'sta', status: 'fail' }])
    expect(execFile).toHaveBeenCalledWith(
      '/managed/ecc-fe',
      ['doctor', '--step', 'review', '--workspace', root, '--json'],
      expect.any(Object),
      expect.any(Function),
    )
    respond({})
    await expect(doctor(root)).rejects.toThrow('No tool diagnostics')
  })
  it('keeps CLI outcomes and stale reasons even if the flow failed', async () => {
    respond({ stale_steps: ['review'], stale_reasons: { review: 'RTL changed' } }, 1)
    expect(await read(root)).toEqual({ scope, stale: true, reason: 'RTL changed' })
    expect(execFile).toHaveBeenCalledWith(
      '/managed/ecc-fe',
      ['report', 'qor', '--workspace', root, '--json'],
      expect.objectContaining({ timeout: 15000 }),
      expect.any(Function),
    )
  })
  it('flags historical results when the inputs to Review have changed', async () => {
    respond({ stale_steps: ['prepare'], stale_reasons: { prepare: 'Input changed' } })
    expect(await read(root)).toEqual({ scope, stale: true, reason: 'Input changed' })
  })
  it('does not mark Review stale for a downstream change', async () => {
    respond({ stale_steps: ['sim'] })
    expect(await read(root)).toEqual({ scope })
  })
  it('rejects mismatched workspaces, missing scope and execution errors', async () => {
    respond({ workspace: '/another' })
    await expect(read(root)).rejects.toThrow('no Review scope')
    respond({ review_scope: null })
    await expect(read(root)).rejects.toThrow('no Review scope')
    respond({}, 2)
    await expect(read(root)).rejects.toThrow('Could not run')
  })
})
