import { afterEach, expect, it, vi } from 'vitest'
import * as transport from '../copilot/providerTransport'
import type { ExecutionContext } from './orchestration'
import { plan } from './runnerPlanner'
import { TestRunner } from './runnerTestKit'
import { validateProposals } from './runnerValidation'
import { tuningParameters } from './tuningParameters'

afterEach(() => {
  vi.restoreAllMocks()
})

it('validates only translated timing controls and selects them from the current catalog', () => {
  const catalog = tuningParameters([
    { param: 'timing_opt.hold_margin', firstAffected: 'cts', tool: 'placeopt' },
    {
      param: 'timing_opt.vt_suffixes',
      firstAffected: 'cts',
      tool: 'placeopt',
      support: {
        schemaVersion: 1,
        catalogued: true,
        native: 'supported',
        consumption: 'unknown',
        recommendable: true,
      },
    },
  ])
  const validate = (set: string) =>
    validateProposals([{ label: 'Hold', rationale: 'Hold repair', sets: [set] }], 1)
  for (const set of [
    'timing_opt.hold_margin=0.1',
    'cts:timing_opt.hold_margin=0.1',
    'routing:timing_opt.hold_margin=0.1',
    'timing_opt.vt_suffixes=["_9THVT","_9TSVT"]',
  ]) {
    expect(() => validate(set)).not.toThrow()
    expect(catalog.select([set], 'cts', 'routing')).toEqual([set])
  }
  for (const set of [
    'timing_optimization:timing_opt.hold_margin=0.1',
    'sizer.hold_stage.hold_margin=0.1',
    'placement:dreamplace.target_density=0.65',
    'timing_opt.hold_margin=3',
    'timing_opt.vt_suffixes=["invalid"]',
  ])
    expect(() => validate(set)).toThrow('Invalid runner input')
})

it('accepts model hold margins only for the active PlaceOpt scopes', async () => {
  const runner = new TestRunner()
  const ctx: ExecutionContext = {
    session: {
      ...runner.tune(),
      profile: {
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'local',
        sourceKind: 'local-discovered',
        egressPolicy: 'local_only',
        byokProvider: 'openai-compatible',
        localCliTool: 'codex',
        credentialKind: 'none',
      },
      status: 'running',
      persistenceMode: 'window_bound',
      createdAt: 0,
      updatedAt: 0,
      seq: 0,
      events: [],
    },
    job: { outcomes: {}, deadline: Infinity },
    signal: new AbortController().signal,
    ecc: runner.ecc,
    checkpoint: vi.fn(),
    progress: vi.fn(),
    requestDecision: vi.fn(),
    run: vi.fn(),
  }
  const request = vi.spyOn(transport, 'providerRequest')
  try {
    for (const [setting, allowed] of [
      ['timing_opt.hold_margin=0.1', true],
      ['cts:timing_opt.hold_margin=0.1', true],
      ['routing:timing_opt.hold_margin=0.1', true],
      ['timing_optimization:timing_opt.hold_margin=0.1', false],
      ['placement:timing_opt.hold_margin=0.1', false],
      ['sizer.hold_stage.hold_margin=0.1', false],
      ['placement:dreamplace.target_density=0.65', false],
      ['timing_opt.vt_suffixes=["_9THVT"]', false],
    ] as const) {
      const proposals = [{ label: 'Hold', rationale: 'Hold repair', sets: [setting] }]
      const content = JSON.stringify(proposals)
      request.mockResolvedValueOnce(
        Response.json({ choices: [{ message: { content } }] }),
      )
      expect(await plan(ctx, {}, 1)).toEqual(allowed ? proposals : undefined)
    }
  } finally {
    await runner.dispose()
  }
})
