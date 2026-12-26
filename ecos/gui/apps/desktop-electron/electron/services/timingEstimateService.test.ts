import { existsSync } from 'node:fs'
import { mkdtemp, writeFile, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import measurement from '../../../../packages/ai-core/src/__tests__/timing.json'
import { runPpaTool, ppaIntent } from './aiRunner/ppaTool'
import { createPpaPreflight } from './ai/ppaPreflight'
import { geometry } from './estimateTestGeometry'
import { TimingEstimateService, timingEstimateTimeout } from './timingEstimateService'

const realEcc =
  process.env.ECOS_REAL_ECC_WRAPPER?.trim() || process.env.ECOS_REAL_ECC_BIN?.trim()
const gcd = new URL('../../../../../../ecc/docs/examples/gcd/gcd.v', import.meta.url)
const input = {
  targetProfile: 'mpc-frame',
  files: [{ path: 'test.v', content: 'module test; endmodule' }],
}
const resolve = async (path: string) => path
afterEach(() => vi.unstubAllEnvs())

async function mockCli(script = 'cat "$FIXTURE/$1"', timeoutMs = 5000) {
  const root = await mkdtemp(join(tmpdir(), 'test-timing-'))
  onTestFinished(() => rm(root, { recursive: true, force: true }))
  const bin = join(root, 'ecc')
  await writeFile(bin, '#!/bin/sh\necho "$@" >> "$FIXTURE/log"\n' + script + '\n', {
    mode: 0o700,
  })
  await writeFile(join(root, 'timing-estimate'), JSON.stringify(measurement))
  await writeFile(join(root, 'pdk'), JSON.stringify(geometry))
  vi.stubEnv('ECC_TIMING_ESTIMATE_BIN', '')
  vi.stubEnv('ECC_AREA_ESTIMATE_BIN', bin)
  const service = new TimingEstimateService({
    executable: () => null,
    environment: () => ({ ...process.env, FIXTURE: root }),
    timeoutMs,
  })
  return { root, service, log: () => readFile(join(root, 'log'), 'utf8') }
}

it.runIf(realEcc && existsSync(gcd))(
  'measures real ICS55 9T gcd and reuses the netlist offline',
  async () => {
    vi.stubEnv('ECC_TIMING_ESTIMATE_BIN', realEcc)
    vi.stubEnv('ECC_AREA_ESTIMATE_BIN', '/unused')
    const environment = vi.fn(() => process.env)
    const service = new TimingEstimateService({ executable: () => null, environment })
    const result = await service.run(
      1,
      {
        ...input,
        mode: 'combined',
        files: [{ path: 'gcd.v', content: await readFile(gcd, 'utf8') }],
        topModule: 'gcd',
        clockPort: 'clk',
        targetFrequencyMhz: 100,
      },
      resolve,
    )
    expect(result.measurement).toMatchObject({
      status: 'complete',
      topModule: 'gcd',
      postSynthSta: {
        verifiedSignoffFmaxMhz: null,
        wireloadModel: 'zero_wireload',
        setupWnsNs: expect.any(Number),
      },
      areaMeasurement: { status: 'complete', profileId: 'fast-timing-v1' },
    })
    expect(result.measurement.criticalPaths.length).toBeGreaterThan(0)
    expect(result.physicalEstimate?.dieAreaUm2).toBeGreaterThan(0)
    expect(result.fit?.pricingMode).toBe('area_only')
    const projected = service.whatIf(1, {
      snapshotId: result.snapshotId,
      targetProfile: 'mpc-frame',
      targetFrequencyMhz: 400,
      aspectRatio: 2,
    })
    expect(projected.timingAnalysis.scenarioMode).toBe('fixed_netlist_projection')
    expect(projected.timingAnalysis.measuredPostSynth?.setupWnsNs).toBeCloseTo(
      result.measurement.postSynthSta!.setupWnsNs - 7.5,
    )
    expect(projected.physicalEstimate?.scenarioMode).toBe('fixed_mapping_projection')
    expect(environment).toHaveBeenCalledOnce()
  },
  100000,
)

it('runs one synthesis and reprojects only the owning window snapshot with no subprocess', async () => {
  const { service, log } = await mockCli()
  const baseline = await service.run(
    1,
    {
      ...input,
      topModule: 'test',
      clockPort: 'clk',
      targetFrequencyMhz: 100,
      topPaths: 7,
    },
    resolve,
  )
  const before = await log()
  expect(before.trim().split('\n')).toHaveLength(2)
  expect(before).toContain('--profile fast-timing-v1 --output-dir')
  expect(before).toContain(
    '--json --top-paths 7 --top test --clock clk --frequency-mhz 100',
  )
  expect(before).toContain('pdk inspect --json')
  expect(existsSync(before.split(' ')[2])).toBe(false)
  const options = {
    snapshotId: baseline.snapshotId,
    targetProfile: 'mpw',
    targetFrequencyMhz: 400,
    overrideUtilizations: { compact: 0.85 },
  }
  expect(() => service.whatIf(2, options)).toThrow('快照')
  expect(service.whatIf(1, options)).toMatchObject({
    timingAnalysis: { measuredPostSynth: { setupWnsNs: -1.08, setupTnsNs: null } },
    physicalEstimate: { scenarios: { compact: { targetUtilization: 0.85 } } },
    fit: { profile: 'mpw' },
  })
  expect(await log()).toBe(before)
  service.clearWindow(1)
  expect(() => service.whatIf(1, options)).toThrow('快照')
})

it('stages custom constraints privately, respects SDC frequency and skips PDK inspection in timing mode', async () => {
  const { service, root, log } = await mockCli(
    'for arg in "$@"; do case "$arg" in *.sdc) cat "$arg" > "$FIXTURE/sdc";; esac; done\ncat "$FIXTURE/$1"',
  )
  const profile = { profileId: 'timing-opt-v1', synthesisStrategy: 'DELAY 4' }
  await writeFile(
    join(root, 'timing-estimate'),
    JSON.stringify({
      ...measurement,
      ...profile,
      sdcSource: 'user_sdc',
      areaMeasurement: { ...measurement.areaMeasurement, ...profile },
    }),
  )
  const sdcContent = 'create_clock -period 10 [get_ports clk]'
  const result = await service.run(
    1,
    {
      ...input,
      mode: 'timing',
      profile: 'timing-opt-v1',
      sdcContent,
      targetFrequencyMhz: 800,
    },
    resolve,
  )
  expect(result).toMatchObject({
    physicalEstimate: null,
    fit: null,
    timingAnalysis: {
      scenarioMode: 'measured_baseline',
      measuredPostSynth: { targetFrequencyMhz: 100 },
    },
  })
  expect(await readFile(join(root, 'sdc'), 'utf8')).toBe(sdcContent)
  expect(await log()).not.toContain('pdk inspect')
  expect(existsSync((await log()).split('--sdc ')[1].trim())).toBe(false)
})
it('rejects malformed output, unsupported versions and missing runtimes', async () => {
  const old = await mockCli('echo "No such command timing-estimate" >&2; exit 2')
  await expect(old.service.run(1, input, resolve)).rejects.toMatchObject({
    code: 'ECC_TIMING_ESTIMATE_UNSUPPORTED',
    ecos_error: { code: 'tool.not_available' },
  })
  const broken = await mockCli('echo "{}"')
  await expect(broken.service.run(1, input, resolve)).rejects.toThrow('时序数据')
  vi.stubEnv('ECC_AREA_ESTIMATE_BIN', '')
  await expect(broken.service.run(1, input, resolve)).rejects.toThrow('安装 ECC')
})
it('aborts process groups on close and timeout, rejecting overlapping jobs', async () => {
  const { service, log } = await mockCli('sleep 30 & wait')
  const pending = service.run(1, { ...input, noClock: true }, resolve)
  await vi.waitFor(async () => expect(await log()).toContain('--no-clock'))
  await expect(service.run(1, input, resolve)).rejects.toThrow('正在运行')
  service.clearWindow(1)
  await expect(pending).rejects.toMatchObject({
    code: 'ECC_TIMING_ESTIMATE_CANCELLED',
    ecos_error: { code: 'operation.cancelled' },
  })
  expect(service.running).toBe(false)
  const timed = await mockCli('sleep 30 & wait', 100)
  await expect(timed.service.run(1, input, resolve)).rejects.toMatchObject({
    code: 'ECC_TIMING_ESTIMATE_TIMEOUT',
    ecos_error: { code: 'resource.wall_timeout' },
  })
})

it('runs combined local Copilot estimation and reuses only the active workspace snapshot', async () => {
  const { service, log, root } = await mockCli()
  for (const prompt of ['Fmax', 'WNS', 'critical path', 'area', '流水线', 'pipelining'])
    expect(ppaIntent(prompt)).toBe('ecc_timing_estimate')
  expect(ppaIntent('打开版图')).toBeUndefined()
  const scope = { workspacePath: join(root, 'main'), projectRoot: root }
  const signal = new AbortController().signal
  const baseline = await runPpaTool(service, 1, scope, '评估面积和 Fmax', signal)
  expect(baseline.mapped).toBeGreaterThan(0)
  expect(baseline.die).toBeGreaterThan(0)
  const prompt = '推演评估 ' + baseline.snapshotId + ' 在高拥塞 500 MHz'
  const after = await runPpaTool(service, 1, scope, prompt, signal)
  expect(after.projection).toBe(true)
  expect(after.expected).toBeLessThan(baseline.expected!)
  expect(after.verifiedSignoffFmaxMhz).toBeNull()
  expect((await log()).trim().split('\n')).toHaveLength(2)
  await expect(
    runPpaTool(service, 1, { ...scope, workspacePath: '/other' }, prompt, signal),
  ).rejects.toThrow('失效')
})
it.each(['unmapped_memory', 'unresolved_blackbox'])(
  'surfaces %s without inventing signoff',
  async (status) => {
    const { root } = await mockCli()
    await writeFile(
      join(root, 'timing-estimate'),
      JSON.stringify({
        ...measurement,
        status,
        postSynthSta: null,
        criticalPaths: [],
        areaMeasurement: null,
      }),
    )
    const assess = createPpaPreflight({
      environment: () => ({ ...process.env, FIXTURE: root }),
      executable: () => null,
    })
    const { estimate } = await assess({ ...input, targetProfile: 'free' })
    expect(estimate?.hints.join()).toContain(status)
    expect(estimate?.verifiedSignoffFmaxMhz).toBeNull()
  },
)

it('stops preflight after thirty seconds even if the runtime is still resolving', async () => {
  vi.useFakeTimers()
  try {
    const assess = createPpaPreflight({
      environment: () => new Promise<NodeJS.ProcessEnv>(() => {}),
      executable: () => null,
    })
    const pending = assess({ ...input, targetProfile: 'free' })
    await vi.advanceTimersByTimeAsync(29999)
    expect(assess.isRunning()).toBe(true)
    await vi.advanceTimersByTimeAsync(1)
    expect(await pending).toEqual({
      error: '快速 PPA 评估超时，已跳过（不影响后续流程）。',
    })
    expect(assess.isRunning()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
it('suggests an executable override for preflight on older ECC runtimes', async () => {
  await mockCli('echo "No such command timing-estimate" >&2; exit 2')
  const assess = createPpaPreflight({
    environment: () => process.env,
    executable: () => null,
  })
  expect((await assess({ ...input, targetProfile: 'free' })).error).toContain(
    'ECC_TIMING_ESTIMATE_BIN',
  )
})

it.each(['sta_failed', 'failed', 'resource_limit'])(
  'decodes the real timing exit 1 contract for %s, including preflight',
  async (status) => {
    const { root, service } = await mockCli('cat "$FIXTURE/$1"; exit 1')
    await writeFile(
      join(root, 'timing-estimate'),
      JSON.stringify({
        ...measurement,
        status,
        warnings: ['credential=hidden-warning'],
        postSynthSta: null,
        criticalPaths: [],
        resourceUsage: { wallMs: 42, peakRssMb: 100, accessToken: 'hidden-key' },
      }),
    )
    const expected = {
      ecos_error: {
        code: 'operation.compilation_failed',
        details: { status, profileId: 'fast-timing-v1', wallMs: 42, peakRssMb: 100 },
      },
    }
    await expect(service.run(1, input, resolve)).rejects.toMatchObject(expected)
    const assess = createPpaPreflight({
      executable: () => null,
      environment: () => ({ ...process.env, FIXTURE: root }),
    })
    const result = await assess({ ...input, targetProfile: 'free' })
    expect(result).toMatchObject(expected)
    expect(JSON.stringify(result)).not.toMatch(/hidden-|warnings|criticalPaths/)
  },
)

it.each(['stdout', 'stderr'])(
  'preserves a valid native envelope on %s and drops private output',
  async (stream) => {
    const { service, root } = await mockCli(
      'cat "$FIXTURE/$1"' + (stream === 'stderr' ? ' >&2' : '') + '; exit 1',
    )
    const diagnostic = {
      occurrence_id: 'diag_12345678',
      fingerprint: 'v2:' + 'a'.repeat(32),
      code: 'tool.native_crash',
      category: 'tool_crash',
      severity: 'error',
      confidence: 'confirmed',
      origin: 'native',
      summary: 'STA stopped. token=xx ' + '🌳'.repeat(488),
      outcome: {
        execution: 'crashed',
        domain: 'unknown',
        gate: 'unknown',
        integrity: 'unverified',
      },
    }
    const envelope = {
      schema_version: 1,
      occurrence_id: 'err_12345678',
      code: 'tool.native_crash',
      category: 'tool_crash',
      retry_mode: 'never',
      retryable: false,
      request_id: 'req-cli',
      message: 'hidden-message',
      details: { stderr: 'hidden-raw' },
      diagnostic,
    }
    await writeFile(
      join(root, 'timing-estimate'),
      JSON.stringify({ ecos_error: envelope }),
    )
    const error = await service.run(1, input, resolve).catch((e: unknown) => e)
    expect(error).toMatchObject({
      ecos_error: {
        occurrence_id: envelope.occurrence_id,
        code: envelope.code,
        request_id: envelope.request_id,
        retryable: false,
        diagnostic: { ...diagnostic, summary: expect.stringContaining('STA stopped') },
      },
    })
    expect(String(error) + JSON.stringify(error)).not.toMatch(/hidden-|token=xx/)
    const summary = (error as { ecos_error: { diagnostic: { summary: string } } })
      .ecos_error.diagnostic.summary
    expect(Array.from(summary).length).toBeLessThanOrEqual(512)
    expect(summary.endsWith('🌳')).toBe(true)
  },
)

it('does not replace a cancellation envelope with an external abort reason', async () => {
  const { service } = await mockCli()
  await expect(
    service.run(1, input, resolve, AbortSignal.abort('hidden-reason')),
  ).rejects.toMatchObject({
    code: 'ECC_TIMING_ESTIMATE_CANCELLED',
    ecos_error: { code: 'operation.cancelled' },
  })
})

it('uses the project directly with its PDK overrides, frequency and filelist directives', async () => {
  const { service, root, log } = await mockCli(`
    test "$PWD" = "$FIXTURE" || exit 2
    grep -q '+define+WITH_IO' rtl.f || exit 2
    grep -q 'ram.lib' ecc.toml || exit 2
    cat "$FIXTURE/$1"`)
  await writeFile(
    join(root, 'ecc.toml'),
    `
[design]
rtl = ["rtl.f"]
frequency_mhz = 175
[pdk]
name = "ics55"
[pdk.overrides]
lefs = ["/private/io.lef", "/private/ram.lef"]
libs = ["/private/io.lib", "/private/ram.lib"]
`,
  )
  await writeFile(join(root, 'rtl.f'), '+define+WITH_IO\ntop.sv\n')
  const project = { workspacePath: root, targetProfile: 'free' }
  await service.run(1, project, resolve)
  expect(await log()).toContain('--frequency-mhz 175')
  await writeFile(
    join(root, 'timing-estimate'),
    JSON.stringify({
      ...measurement,
      status: 'failed',
      warnings: [
        'note',
        '/private/top.v:14: ERROR: unknown module PDBSDU token=hidden-key',
        'ERROR: second',
      ],
    }),
  )
  const error = await service.run(1, project, resolve).catch((e: unknown) => e)
  expect(String(error)).toMatch(/Yosys.*PDBSDU.*ics55.*io.lef.*ram.lef.*io.lib.*ram.lib/)
  expect(String(error) + JSON.stringify(error)).not.toMatch(/hidden-key|private|second/)
})

it('retains measured area after a structured STA timeout without claiming timing', async () => {
  const { root, service } = await mockCli(
    'cat "$FIXTURE/$1"; if [ "$1" = timing-estimate ]; then exit 1; fi',
  )
  await writeFile(
    join(root, 'timing-estimate'),
    JSON.stringify({
      ...measurement,
      status: 'sta_failed',
      postSynthSta: null,
      criticalPaths: [],
      warnings: ['Post-synthesis STA timed out'],
    }),
  )
  const result = await service.run(1, input, resolve)
  expect(result.measurement.warnings.join()).toContain('STA 超时')
  expect(result.measurement.postSynthSta).toBeNull()
  expect(result.physicalEstimate?.dieAreaUm2).toBeGreaterThan(0)
  expect(result.measurement.areaMeasurement?.macroInventory).toEqual(
    measurement.areaMeasurement.macroInventory,
  )
})

it('reads a completed synthesis checkpoint on wall timeout and still supports projections', async () => {
  const { root, service } = await mockCli(
    `
    if [ "$1" = timing-estimate ]; then
      mkdir -p "$TMPDIR/out"
      cp "$FIXTURE/area" "$TMPDIR/out/measurement.json"
      sleep 30 & wait
    else
      cat "$FIXTURE/$1"
    fi`,
    350,
  )
  await writeFile(join(root, 'area'), JSON.stringify(measurement.areaMeasurement))
  const result = await service.run(1, input, resolve)
  expect(result.measurement.warnings.join()).toContain('STA 超时')
  expect(result.measurement.areaMeasurement?.mappedStdCellAreaUm2).toBe(
    measurement.areaMeasurement.mappedStdCellAreaUm2,
  )
  expect(
    service.whatIf(1, { snapshotId: result.snapshotId, targetProfile: 'free' })
      .physicalEstimate?.dieAreaUm2,
  ).toBeGreaterThan(0)
})

it('uses a five-minute default and accepts a positive timing timeout', () => {
  expect(timingEstimateTimeout('')).toBe(300_000)
  expect(timingEstimateTimeout('-5')).toBe(300_000)
  expect(timingEstimateTimeout('900000')).toBe(900_000)
})

it('reports measured Yosys facts when legacy ECC times out before publishing JSON', async () => {
  const { service } = await mockCli(
    `
    scratch="$TMPDIR/ecc-timing-test"
    mkdir -p "$scratch/feature"
    echo '{"design":{"area":123.5,"num_cells":94858}}' > "$scratch/feature/synthesis_stat.json"
    echo '2 macros, 94,858 cells' > "$scratch/sta.log"
    sleep 30 & wait`,
    350,
  )
  await expect(service.run(1, input, resolve)).rejects.toMatchObject({
    code: 'ECC_TIMING_ESTIMATE_TIMEOUT',
    message: expect.stringMatching(/STA 超时.*123.5.*94858.*宏单元 2/),
    details: {
      stage: 'post_synth_sta',
      yosysAreaUm2: 123.5,
      cellCount: 94858,
      macroCount: 2,
    },
  })
})
