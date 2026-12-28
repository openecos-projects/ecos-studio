import { createHash } from 'node:crypto'
import { mkdir, link, mkdtemp, writeFile, symlink, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { it, expect, onTestFinished } from 'vitest'
import type { EccWorkspaceRuntimeSnapshot } from '@ecos-studio/shared'
import { diskPressure, experimentReadiness, exportReceipt } from './experimentService'

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'experiment-'))
  onTestFinished(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'origin'))
  const source = join(directory, 'origin', 'design.v')
  await writeFile(source, 'module top; endmodule')
  const snapshot = {
    directory,
    workspaceHandle: 'private-session',
    configuration: {
      workspaceSpec: {
        inputs: [{ role: 'rtl', inputId: 'dut' }],
        design: { topModule: 'PicoRV32A', clockPort: 'clk' },
        parameters: {
          'floorplan.core_util': 0.78,
          'design.frequency_mhz': 100,
          api_key: 'sk-do-not-print',
          token: 'super-secret',
          'place.target_density': '/home/person/.ssh',
        },
        pdk: { familyId: 'ics55', version: '2.0.0' },
        flow: { skip_steps: ['drc'] },
      },
      workspaceBindings: { inputs: { dut: source }, pdk: { root: '/home/person/pdk' } },
    },
    flow: {
      steps: [
        { name: 'sta', state: 'Success' },
        { name: 'power_analysis', state: 'skipped' },
        { name: 'emir', state: 'failed' },
      ],
    },
    engineeringSnapshot: {
      workspaceId: 'baseline',
      workspaceRevision: 3,
      metrics: [
        { id: 'sta_setup_wns', value: 0 },
        { id: 'sta_setup_wns', value: -0.1 },
        { id: 'lvs_count', value: 0 },
        { id: 'die_area', value: 5000 },
        { id: 'emir_technology_is_synthetic', value: 1 },
        { id: 'macro_count', value: 3 },
        { id: 'qor_score', value: 65 },
        { id: 'gate_equivalents', value: 16000 },
      ],
    },
  } as unknown as EccWorkspaceRuntimeSnapshot
  return { snapshot, installations: [], source }
}
it('preserves recorded historical steps without offering to resume a retired flow', async () => {
  const context = await fixture()
  context.snapshot.flow.steps[0].name = 'diff_sizing'
  const readiness = await experimentReadiness(context)
  expect(readiness.activeSteps).toEqual(['diff_sizing', 'emir'])
  expect(readiness.resumeStep).toBeUndefined()
  const { json } = await exportReceipt(context)
  expect(JSON.parse(json).stepStates[0]).toEqual({
    step: 'diff_sizing',
    state: 'succeeded',
  })
})

it('exports a deterministic digest and only allowlisted, measured fields to both formats', async () => {
  const ctx = await fixture()
  const { json, markdown } = await exportReceipt(ctx)
  expect(markdown).toContain('EMIR synthetic EMIR · 仅供探索')
  expect(markdown).toContain('staSetupWns = -0.1')
  expect(json).not.toMatch(
    /super-secret|private-session|sk-do-not-print|\/home\/person|design\.v/,
  )
  expect(markdown).not.toMatch(
    /super-secret|private-session|sk-do-not-print|\/home\/person|design\.v/,
  )
  expect(markdown).not.toContain(ctx.snapshot.directory)
  const data = JSON.parse(json)
  expect(data).toMatchObject({
    schemaVersion: 'ecc-experiment-receipt-v1',
    sourceDigest:
      'sha256:' +
      createHash('sha256')
        .update(
          'design.v\0' +
            String(Buffer.byteLength('module top; endmodule')) +
            '\0module top; endmodule',
        )
        .digest('hex'),
    params: { 'floorplan.core_util': 0.78, 'design.frequency_mhz': 100 },
    versions: { pdkVersion: '2.0.0', pdk: 'ics55', runtimeEcc: null },
    summary: {
      staSetupWns: -0.1,
      lvsCount: 0,
      drcCount: null,
      dieArea: 5000,
      qor: 65,
      verifiedSignoffFmaxMhz: null,
    },
    stepStates: [
      { step: 'sta', state: 'succeeded' },
      { step: 'power_analysis', state: 'skipped' },
      { step: 'emir', state: 'failed' },
    ],
    evidenceScope: { emir: 'synthetic EMIR · 仅供探索' },
    reproduce: {
      cli: 'ecc run --project . --workspace <workspace-id> --from sta --to emir',
    },
  })
  expect((await exportReceipt(ctx)).json).toBe(json)
  await writeFile(ctx.source, 'module changed; endmodule')
  expect(JSON.parse((await exportReceipt(ctx)).json).sourceDigest).not.toBe(
    data.sourceDigest,
  )
})
it('refuses to digest symlinks and never inserts shell syntax into commands', async () => {
  const ctx = await fixture()
  await rm(ctx.source)
  await symlink('/etc/passwd', ctx.source)
  ctx.snapshot.engineeringSnapshot!.workspaceId = 'bad; touch marker'
  const report = await exportReceipt(ctx)
  expect(JSON.parse(report.json)).toMatchObject({
    sourceDigest: null,
  })
  expect(report.markdown).not.toContain('touch marker')
})
it('inspects disk and CPU and separates absent tools, missing checks, and synthetic EMIR', async () => {
  const data = await experimentReadiness(await fixture())
  expect(data).toMatchObject({
    activeSteps: ['sta', 'emir'],
    skippedSteps: ['drc', 'power_analysis'],
    emir: 'synthetic',
    hardMacros: true,
    gateEquivalents: 16000,
    largeDesignHint: true,
    pdk: 'unverified',
    ecc: 'unknown',
  })
  expect(data.cores).toBeGreaterThan(0)
  expect(data.freeRamBytes).toBeGreaterThan(0)
  expect(data.freeDiskBytes).toBeGreaterThan(0)
  expect(data.missingChecks).toContain('drc')
})

it('reports the synthesis population and explicit outline separately from later implementation rows', async () => {
  const context = await fixture()
  const { snapshot } = context
  snapshot.parameters = { die: { size: [251.25, 258] } }
  const reading = snapshot.engineeringSnapshot!.metrics[0]
  snapshot.engineeringSnapshot!.metrics = [
    { ...reading, scope: 'synthesis', id: 'synthesis_cell_count', value: 20792 },
    { ...reading, scope: 'cts', id: 'std_cell_count', value: 25509 },
  ]
  expect(await experimentReadiness(context)).toMatchObject({
    cells: 20792,
    fixedFrame: true,
  })
})

it('never hashes unregistered hard links', async () => {
  const ctx = await fixture()
  await link(ctx.source, join(ctx.snapshot.directory, 'outside.v'))
  expect(JSON.parse((await exportReceipt(ctx)).json).sourceDigest).toBeNull()
})

it('distinguishes reported, exploratory and synthetic evidence and rejects inherited names', async () => {
  const ctx = await fixture()
  ctx.snapshot.engineeringSnapshot!.metrics = []
  ctx.snapshot.flow.steps[0].name = 'constructor'
  for (const mode of ['reported', 'exploratory', 'synthetic']) {
    const context = {
      ...ctx,
      emir: {
        available: true,
        technologyIsSynthetic: mode === 'synthetic',
        exploratory: mode !== 'reported',
      },
    }
    expect((await experimentReadiness(context)).emir).toBe(mode)
    const { json } = await exportReceipt(context)
    expect(JSON.parse(json).evidenceScope.emir).toContain(mode)
    expect(json).not.toContain('constructor')
  }
})

it.each([
  [6999, 'green'],
  [7000, 'yellow'],
  [8499, 'yellow'],
  [8500, 'red'],
  [10000, 'red'],
])('classifies %i used blocks without rounding', (used, diskWatermark) => {
  expect(diskPressure(10000, 10000 - used)).toEqual({
    diskWatermark,
    diskUsedPercent: used / 100,
  })
  expect(diskPressure(0, 0)).toEqual({ diskWatermark: null, diskUsedPercent: null })
})
