import { geometry } from './estimateTestGeometry'
import { existsSync } from 'node:fs'
import { mkdtemp, writeFile, rm, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import measurement from '../../../../packages/ai-core/src/__tests__/area.json'
import { AreaEstimateService, fitAreaEnvelope } from './areaEstimateService'
import { readAreaFiles } from './areaEstimateCli'

const realEcc =
  process.env.ECOS_REAL_ECC_WRAPPER?.trim() || process.env.ECOS_REAL_ECC_BIN?.trim()
const input = {
  targetProfile: 'mpc-frame',
  topModule: 'test',
  clockPort: 'clk',
  targetFrequencyMhz: 100,
  files: [
    {
      path: 'test.sv',
      content:
        'module test(input clk, input [7:0] a,b, output reg [7:0] y); always @(posedge clk) y <= a+b; endmodule',
    },
  ],
}
const project = vi.fn(async (path: string) => path)
afterEach(() => vi.unstubAllEnvs())
async function mockCli(script = 'cat "$FIXTURE/$1"', timeoutMs = 5000) {
  const root = await mkdtemp(join(tmpdir(), 'test-area-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const bin = join(root, 'ecc')
  await writeFile(bin, '#!/bin/sh\necho "$@" >> "$FIXTURE/log"\n' + script + '\n', {
    mode: 0o700,
  })
  await writeFile(join(root, 'area-estimate'), JSON.stringify(measurement))
  await writeFile(join(root, 'pdk'), JSON.stringify(geometry))
  vi.stubEnv('ECC_AREA_ESTIMATE_BIN', '')
  const service = new AreaEstimateService({
    executable: () => bin,
    environment: () => ({ ...process.env, FIXTURE: root }),
    timeoutMs,
  })
  return { root, service, log: () => readFile(join(root, 'log'), 'utf8') }
}

it.runIf(realEcc)(
  'measures RTL using real ECC and the installed ICS55 PDK',
  async () => {
    vi.stubEnv('ECC_AREA_ESTIMATE_BIN', realEcc)
    const service = new AreaEstimateService({
      executable: () => null,
      environment: () => process.env,
    })
    const result = await service.run(1, input, project)
    expect(result.measurement).toMatchObject({
      status: 'complete',
      topModule: 'test',
      timing: { staAvailable: false, verifiedFmaxMhz: null },
    })
    expect(result.physicalEstimate.dieAreaUm2).toBeGreaterThan(0)
    expect(result.fit?.pricingMode).toBe('area_only')
  },
  100000,
)

it.runIf(realEcc)(
  'normalizes a real coarse memory inventory and blocks unknown cells',
  async () => {
    vi.stubEnv('ECC_AREA_ESTIMATE_BIN', realEcc)
    const service = new AreaEstimateService({
      executable: () => null,
      environment: () => process.env,
    })
    const measure = (content: string) =>
      service.run(
        1,
        { targetProfile: 'mpc-frame', files: [{ path: 'test.v', content }] },
        project,
      )
    const ram =
      await measure(`module ram(input clk,input [11:0] addr,input [31:0] data,input we,output reg [31:0] y);
    reg [31:0] words[0:4095];
    always @(posedge clk) begin if(we) words[addr]<=data; y<=words[addr]; end
  endmodule`)
    expect(ram.measurement.inferredMemories[0]).toMatchObject({
      name: 'words',
      width: 32,
      depth: 4096,
      kibit: 128,
      estimatedDffLowerBoundUm2: expect.any(Number),
    })
    expect(ram.physicalEstimate.dieAreaUm2).toBeNull()
    expect(ram.fit).toBeNull()
    const blackbox = await measure(
      'module foo(input a,output y); missing u(.a(a),.y(y)); endmodule',
    )
    expect(blackbox.physicalEstimate.reasonCode).toBe('UNRESOLVED_MACRO_GEOMETRY')
    expect(blackbox.fit).toBeNull()
  },
  190000,
)

it('stages privately, cleans up, caches PDK by digest and projects only the owning window snapshot offline', async () => {
  const { service, log, root } = await mockCli()
  const { snapshotId } = await service.run(1, input, project)
  const before = await log()
  expect(before).toContain('--profile fast-estimate-v1 --output-dir')
  expect(before).toContain('--json --top test --clock clk --frequency-mhz 100')
  expect(existsSync(before.split(' ')[2])).toBe(false)
  const base = { snapshotId, targetProfile: 'mpc-frame' }
  expect(() => service.whatIf(2, base)).toThrow('快照')
  expect(
    service.whatIf(1, { ...base, aspectRatio: 2 }).physicalEstimate.scenarioMode,
  ).toBe('measured_baseline')
  for (const change of [
    { targetFrequencyMhz: 150 },
    { hypotheticalMacros: [{ name: 'ram', widthUm: 25, heightUm: 100, count: 2 }] },
  ]) {
    expect(service.whatIf(1, { ...base, ...change }).physicalEstimate).toMatchObject({
      scenarioMode: 'fixed_mapping_projection',
      requiresResynthesisForVerification: true,
    })
  }
  expect(await log()).toBe(before)
  await service.run(
    1,
    { targetProfile: 'free', workspacePath: root, noClock: true },
    project,
  )
  expect((await log()).match(/pdk inspect --json/g)).toHaveLength(1)
  expect(() => service.whatIf(1, base)).toThrow('快照')
})

it.each(['unmapped_memory', 'unresolved_blackbox'])(
  'hides total die area and fit for %s',
  async (status) => {
    const { service, root } = await mockCli()
    await writeFile(
      join(root, 'area-estimate'),
      JSON.stringify({ ...measurement, status }),
    )
    const result = await service.run(1, input, project)
    expect(result.fit).toBeNull()
    expect(result.physicalEstimate.dieAreaUm2).toBeNull()
  },
)
it('rejects symbolic links, oversize files and traversal', async () => {
  const { root, service } = await mockCli()
  const file = join(root, 'test.v')
  await writeFile(file, 'module test; endmodule')
  expect(await readAreaFiles([file])).toEqual([
    { path: 'test.v', content: 'module test; endmodule' },
  ])
  await symlink(file, join(root, 'alias.v'))
  await expect(readAreaFiles([join(root, 'alias.v')])).rejects.toThrow('符号链接')
  await writeFile(file, Buffer.alloc(2097153))
  await expect(readAreaFiles([file])).rejects.toThrow('2 MiB')
  await expect(
    service.run(1, { ...input, files: [{ path: '../bad.v', content: 'bad' }] }, project),
  ).rejects.toThrow('文件名')
})
it('provides actionable guidance for old ECC and rejects malformed success output', async () => {
  const old = await mockCli('echo "No such command area-estimate" >&2; exit 2')
  await expect(old.service.run(1, input, project)).rejects.toMatchObject({
    code: 'ECC_AREA_ESTIMATE_UNSUPPORTED',
    ecos_error: { code: 'tool.not_available' },
    message: expect.stringContaining('更新 ECC'),
  })
  const broken = await mockCli('echo "{}"')
  await expect(broken.service.run(1, input, project)).rejects.toThrow('综合数据')
})
it('kills the subprocess group on close and timeout', async () => {
  const { service, log } = await mockCli('sleep 30 & wait')
  const pending = service.run(1, input, project)
  await vi.waitFor(async () => expect(await log()).toContain('area-estimate'))
  service.clearWindow(1)
  await expect(pending).rejects.toMatchObject({
    code: 'ECC_AREA_ESTIMATE_CANCELLED',
    ecos_error: { code: 'operation.cancelled' },
  })
  const timed = await mockCli('sleep 30 & wait', 100)
  await expect(timed.service.run(1, input, project)).rejects.toMatchObject({
    code: 'ECC_AREA_ESTIMATE_TIMEOUT',
    ecos_error: { code: 'resource.wall_timeout' },
  })
})
it('checks both MPW sides independently, and MPC area, IP and IO limits', () => {
  const box = (w: number, h: number) => ({ widthUm: w, heightUm: h, areaUm2: w * h })
  for (const die of [box(999, 1500), box(1500, 999)])
    expect(fitAreaEnvelope('mpw', die, 2, 100).blockingReasons).toHaveLength(1)
  expect(fitAreaEnvelope('mpw', box(1000, 1000), 2, 100).blockingReasons).toEqual([])
  expect(fitAreaEnvelope('mpc-frame', box(1000, 1000), 0, 66).blockingReasons).toEqual([])
  for (const die of [box(31, 100), box(31.6, 31.6), box(1001, 1000)])
    expect(fitAreaEnvelope('mpc-frame', die, 1, 67).blockingReasons).toHaveLength(3)
})

it.each(['failed', 'resource_limit'])(
  'decodes exit 1 area status %s with only bounded measurement facts',
  async (status) => {
    const { service, root, log } = await mockCli(
      'cat "$FIXTURE/$1"; echo "apiKey=hidden-stderr" >&2; exit 1',
    )
    await writeFile(
      join(root, 'area-estimate'),
      JSON.stringify({
        ...measurement,
        status,
        warnings: ['hidden-warning'],
        resourceUsage: { wallMs: 42, peakRssMb: -1, apiKey: 'hidden-key' },
        stderr: 'hidden-body',
      }),
    )
    const error = await service.run(1, input, project).catch((e: unknown) => e)
    expect(error).toMatchObject({
      code: 'operation.compilation_failed',
      ecos_error: {
        code: 'operation.compilation_failed',
        details: { status, profileId: 'fast-estimate-v1', wallMs: 42 },
      },
    })
    expect(JSON.stringify(error)).not.toMatch(/hidden-|peakRssMb|oom|warnings/)
    expect(await log()).not.toContain('pdk inspect')
    expect(service.running).toBe(false)
  },
)

it.each([
  ['wrong schema', { schemaVersion: 'other', status: 'failed' }],
  ['wrong profile', { profileId: 'fast-timing-v1', status: 'failed' }],
  ['wrong status', { status: 'sta_failed' }],
  ['inconsistent successful status', { status: 'complete' }],
  ['invalid envelope', { ecos_error: { code: 'tool.bogus' } }],
])('rejects exit 1 area output with %s', async (_reason, fields) => {
  const { service, root } = await mockCli('cat "$FIXTURE/$1"; exit 1')
  await writeFile(
    join(root, 'area-estimate'),
    JSON.stringify({ ...measurement, ...fields }),
  )
  await expect(service.run(1, input, project)).rejects.toMatchObject({
    ecos_error: { code: 'diagnostic.contract_invalid' },
  })
})

it.each([
  [
    'echo "hidden-output"; echo "hidden-stderr" >&2; exit 1',
    'operation.compilation_failed',
  ],
  ['echo "hidden-output" >&2; exit 2', 'validation.invalid_input'],
  ['echo "{hidden-json"', 'diagnostic.contract_invalid'],
  ['head -c 4194305 /dev/zero', 'diagnostic.contract_invalid'],
])('never exposes subprocess output on failure (%s)', async (script, code) => {
  const { service } = await mockCli(script)
  const error = await service.run(1, input, project).catch((e: unknown) => e)
  expect(error).toMatchObject({ ecos_error: { code } })
  expect(String(error) + JSON.stringify(error)).not.toContain('hidden-')
})

it('classifies invalid input and missing executables without leaking the command path', async () => {
  const { service, root } = await mockCli()
  vi.stubEnv('ECC_AREA_ESTIMATE_BIN', join(root, 'hidden-command'))
  await expect(service.run(1, {}, project)).rejects.toMatchObject({
    ecos_error: { code: 'validation.invalid_input' },
  })
  const error = await service.run(1, input, project).catch((e: unknown) => e)
  expect(error).toMatchObject({ ecos_error: { code: 'tool.not_available' } })
  expect(String(error) + JSON.stringify(error)).not.toContain('hidden-command')
})

it('keeps the CLI occurrence ID when translating an argument error', async () => {
  const { service, root } = await mockCli('cat "$FIXTURE/$1"; exit 2')
  await writeFile(
    join(root, 'area-estimate'),
    JSON.stringify({
      kind: 'error',
      ecos_error: {
        schema_version: 1,
        occurrence_id: 'err_12345678',
        code: 'cli.usage_error',
        category: 'validation',
        retryable: false,
        retry_mode: 'with_changes',
        message: 'hidden-argument',
      },
    }),
  )
  const error = await service.run(1, input, project).catch((e: unknown) => e)
  expect(error).toMatchObject({
    ecos_error: {
      occurrence_id: 'err_12345678',
      code: 'validation.invalid_input',
    },
  })
  expect(String(error) + JSON.stringify(error)).not.toContain('hidden-argument')
})
