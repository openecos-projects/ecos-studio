import { describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import {
  createReviewCapabilities,
  createReviewDoctor,
  createReviewScopeReader,
} from './frontendReviewScope'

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

it('distinguishes matching version strings using declared targets and legacy help', async () => {
  const read = createReviewCapabilities({}, async () => ({ ECOS_FE_CLI: '/tool/ecc-fe' }))
  function reply(stdout: string) {
    vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
      const done = args.at(-1) as (e: unknown, output: unknown) => void
      done(null, { stdout })
      return {} as ReturnType<typeof execFile>
    })
  }
  reply(JSON.stringify({ ecc_fe: '0.1.0a0', review_targets: ['review.mapping'] }))
  expect(await read()).toMatchObject({ targets: ['review.mapping'], supported: true })
  reply(JSON.stringify({ ecc_fe: '0.1.0a0' }))
  reply('--only Run exactly one step')
  expect(await read()).toMatchObject({ supported: false })
  reply(JSON.stringify({ ecc_fe: '0.1.0a0' }))
  reply('--only Run an isolated Review check, e.g. review.timing')
  expect(await read()).toMatchObject({ supported: true })
})
