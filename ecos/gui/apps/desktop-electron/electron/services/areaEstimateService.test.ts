import { existsSync } from 'node:fs'
import { mkdtemp, writeFile, rm, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import measurement from '../../../../packages/ai-core/src/__tests__/area.json'
import { AreaEstimateService, fitAreaEnvelope } from './areaEstimateService'
import { readAreaFiles } from './areaEstimateCli'

const real = '/var/tmp/ecos-factory-ecc05/ecc-source'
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
const geometry = {
  siteWidthUm: 0.2,
  siteHeightUm: 1.8,
  tapDistanceUm: 58,
  tapCellWidthUm: 1,
  sideEndcapWidthUm: 1,
  boundaryCapHeightUm: 1.8,
  macroPlacementHaloUm: 3,
  macroRoutingHaloUm: 3,
  macroDieMarginUm: 2,
  ioDieMarginUm: 140,
  cornerWidthUm: 119.5,
  signalPadWidthUm: 30,
  routingLayers: ['MET2', 'MET3'],
  nand2ReferenceMaster: 'NAND2X1_9TSVT',
  nand2ReferenceAreaUm2: 1.44,
  pdkDigest: measurement.provenance.pdkDigest,
  libraryDigest: measurement.provenance.libraryDigest,
}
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

it.skipIf(!existsSync(real))(
  'measures RTL using real ecc-source and the installed ICS55 PDK',
  async () => {
    vi.stubEnv('ECC_AREA_ESTIMATE_BIN', real)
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

it.skipIf(!existsSync(real))(
  'normalizes a real coarse memory inventory and blocks unknown cells',
  async () => {
    vi.stubEnv('ECC_AREA_ESTIMATE_BIN', real)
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
  await expect(pending).rejects.toMatchObject({ code: 'ECC_AREA_ESTIMATE_CANCELLED' })
  const timed = await mockCli('sleep 30 & wait', 100)
  await expect(timed.service.run(1, input, project)).rejects.toMatchObject({
    code: 'ECC_AREA_ESTIMATE_TIMEOUT',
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
