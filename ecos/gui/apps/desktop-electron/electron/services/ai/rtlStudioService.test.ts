import { writeStudioManifest } from './studioProjectFixture'
import * as probe from '../copilot/providerProbe'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CopilotProfiles } from '../copilot/copilotProfiles'
import { sha256 } from '../rtlPatch'
import { AiProviderGateway } from './aiProviderGateway'
import { offlineTemplate } from './rtlTemplates'
import { redactHostPaths } from './rtlRedaction'
import { runSimulatorTool } from './simulationSandbox'
import {
  DesktopRtlStudioService,
  applyDraftTransactionally,
  runIsolatedSimulation,
} from './rtlStudioService'

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'draft-test-'))
})
afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})
const base = { mode: 'generate', targetContract: 'generic', clockMode: 'auto' } as const
const counter = offlineTemplate('sync_counter_8bit')
it.each([
  'sync_counter_8bit',
  'pwm_generator_8bit',
  'comb_priority_enc_4bit',
  'mpc66_pwm_breather',
] as const)(
  'generates and self-checks %s with installed tools',
  async (template) => {
    const draft = await new DesktopRtlStudioService().generateDraft({
      ...base,
      source: 'offline-template',
      template,
      targetContract: template.startsWith('mpc') ? 'mpc66_v1' : 'generic',
    })
    expect(draft.topModule).toBe(template)
    expect(draft.designability).toEqual([])
    expect(draft.simulation.passed).toBe(draft.simulation.simulatorAvailable)
    expect(draft.fastcheck.passed).toBe(draft.fastcheck.available)
  },
  70000,
)
it('rechecks edited offline files', async () => {
  const draft = structuredClone(counter)
  draft.files[0].content += '\n// edited'
  const result = await new DesktopRtlStudioService().generateDraft({
    ...base,
    source: 'offline-template',
    template: 'sync_counter_8bit',
    mode: 'refine',
    draft,
  })
  expect(result.files).toEqual(draft.files)
}, 70000)
function studio(
  baseUrl: string,
  egressPolicy = 'local_only',
  deps?: ConstructorParameters<typeof DesktopRtlStudioService>[2],
) {
  const profiles = new CopilotProfiles(
    {
      get: vi.fn().mockResolvedValue({
        baseUrl,
        egressPolicy,
        mode: 'byok',
        model: 'chat',
        roleBindings: { coding_repair: 'rtl' },
        credentialMode: 'env',
        credentialEnvVar: 'ECOS_AI_TEST',
      }),
      set: vi.fn(),
    },
    {
      getApiKey: vi.fn(),
      setApiKey: vi.fn(),
      clearApiKey: vi.fn(),
      encryptionAvailable: vi.fn(),
      hasApiKey: vi.fn(),
    },
  )
  vi.stubEnv('ECOS_AI_TEST', 'private-token')
  return new DesktopRtlStudioService(new AiProviderGateway(profiles), undefined, deps)
}
const llm = { ...base, source: 'llm', prompt: 'counter' } as const
it('repairs fenced JSON from loopback with the active credential and coding role', async () => {
  const seen: string[] = []
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    seen.push(String(req.headers.authorization), body)
    const content =
      seen.length > 2
        ? JSON.stringify({ ...counter, extra: 'private-token' })
        : '\x60\x60\x60json\n' + JSON.stringify(counter).slice(0, -1) + ',}\n\x60\x60\x60'
    res.end(JSON.stringify({ choices: [{ message: { content } }] }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('Invalid server')
    const result = await studio('http://127.0.0.1:' + address.port + '/v1').generateDraft(
      { ...llm, mode: 'refine', draft: counter },
    )
    expect(result.files).toEqual(counter.files)
    await expect(
      studio('http://127.0.0.1:' + address.port + '/v1').generateDraft(llm),
    ).rejects.toThrow(/模型请求失败/)
    expect(seen[0]).toBe('Bearer private-token')
    expect(JSON.parse(seen[1]).model).toBe('rtl')
    expect(seen[1]).toContain('sync_counter')
    expect(seen[1] + JSON.stringify(result)).not.toContain('private-token')
  } finally {
    server.close()
  }
}, 70000)
it.each(['local_only', 'intranet_only'])('blocks external LLM via %s', async (policy) => {
  await expect(studio('https://8.8.8.8/v1', policy).generateDraft(llm)).rejects.toThrow(
    /egress policy/,
  )
})
it('reports missing tools without passing', async () => {
  expect(await runIsolatedSimulation(counter, async () => null)).toEqual({
    simulatorAvailable: false,
    available: false,
    passed: false,
    summary: '本机未安装 iverilog/vvp，已跳过功能仿真（未验证）',
  })
})
it('strips secrets, isolates files and removes sandbox after VCD capture', async () => {
  vi.stubEnv('PRIVATE_API_KEY', 'secret')
  const bin = join(root, 'tool')
  await writeFile(
    bin,
    `#!/bin/sh
[ -z "$PRIVATE_API_KEY$HOME" ] || exit 1
[ "$(stat -c %a .)" = 700 ] || exit 2
[ -f rtl/sync_counter_8bit.v ] || exit 3
pwd > "${root}/cwd"
echo wave > trace.vcd
echo PASS
`,
    { mode: 0o755 },
  )
  expect(await runIsolatedSimulation(counter, async () => bin)).toMatchObject({
    passed: true,
    vcdTail: 'wave\n',
  })
  await expect(
    readdir((await readFile(join(root, 'cwd'), 'utf8')).trim()),
  ).rejects.toMatchObject({ code: 'ENOENT' })
})
it('terminates runaway output and times out process groups', async () => {
  expect(await runSimulatorTool('/bin/sh', ['-c', 'yes'], root, 1024)).toMatchObject({
    ok: false,
    overflow: true,
    output: expect.any(Buffer),
  })
  expect(
    await runSimulatorTool('/bin/sh', ['-c', 'sleep 60 & wait'], root, 1000, 100),
  ).toMatchObject({ ok: false, timedOut: true })
})
it.each(['../x.v', '/tmp/x.v', 'rtl/../x.v', 'x.sdc'])(
  'rejects %s before spawning',
  async (path) => {
    await expect(
      runIsolatedSimulation({ ...counter, files: [{ path, content: '' }] }),
    ).rejects.toThrow(/path|unsupported/i)
  },
)
it.each([
  'module tb; initial $finish;',
  'module tb; initial $finish; module other; endmodule',
])(
  'rejects an incomplete standalone testbench before tool discovery: %s',
  async (content) => {
    const discover = vi.fn()
    await expect(
      runIsolatedSimulation(
        {
          ...counter,
          testbenchTop: 'tb',
          testbench: { path: 'tb.v', content },
        },
        discover,
      ),
    ).rejects.toThrow('Missing testbench top module')
    expect(discover).not.toHaveBeenCalled()
  },
)

it('rejects external HDL file I/O', async () => {
  await expect(
    runIsolatedSimulation({
      ...counter,
      testbenchTop: 'tb',
      testbench: {
        path: 'tb.v',
        content: 'module tb; initial $fopen("/tmp/bad"); endmodule',
      },
    }),
  ).rejects.toThrow(/system task/)
})
const files = ['a.v', 'b.v'].map((path) => ({
  path,
  content: 'new',
  expectedBaseSha256: sha256('original\r\n'),
}))
it('restores exact bytes after injected second publication failure', async () => {
  for (const f of files) await writeFile(join(root, f.path), 'original\r\n')
  let writes = 0
  await expect(
    applyDraftTransactionally(
      { projectRoot: root, files },
      undefined,
      async (from, to) => {
        if (++writes === 2) {
          expect(await readFile(join(root, 'a.v'), 'utf8')).toBe('new')
          throw Error('injected')
        }
        await rename(from, to)
      },
    ),
  ).rejects.toThrow('injected')
  for (const f of files)
    expect(await readFile(join(root, f.path), 'utf8')).toBe('original\r\n')
  expect((await readdir(root)).sort()).toEqual(['a.v', 'b.v'])
})
it('rolls back new files and directories when configure fails', async () => {
  await expect(
    applyDraftTransactionally({ projectRoot: root, files: counter.files }, async () => {
      throw Error('configure')
    }),
  ).rejects.toThrow('configure')
  expect(await readdir(root)).toEqual([])
})
it('prevents unguarded and stale overwrites, and rejects symlinks', async () => {
  await writeFile(join(root, 'a.v'), 'different')
  await symlink(root, join(root, 'alias'))
  for (const f of [
    files[0],
    { path: 'a.v', content: 'new' },
    { path: 'alias/b.v', content: 'new' },
  ])
    await expect(
      applyDraftTransactionally({ projectRoot: root, files: [f] }),
    ).rejects.toThrow(/FILE_CONTENT_CHANGED|ENOTDIR|ELOOP|symlink/i)
  expect(await readFile(join(root, 'a.v'), 'utf8')).toBe('different')
})
it('commits a checked update and new file', async () => {
  await writeFile(join(root, 'a.v'), 'original\r\n')
  const result = await applyDraftTransactionally({
    projectRoot: root,
    files: [files[0], ...counter.files],
  })
  expect(result.written[0].sha256).toBe(sha256('new'))
  expect(await readFile(join(root, 'a.v'), 'utf8')).toBe('new')
})

it('never treats exit code zero without a successful self-check as passing', async () => {
  const bin = join(root, 'silent')
  await writeFile(bin, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  expect(await runIsolatedSimulation(counter, async () => bin)).toMatchObject({
    simulatorAvailable: true,
    passed: false,
  })
})
it('rejects an offline template inconsistent with clock or interface choices', async () => {
  const service = new DesktopRtlStudioService()
  const options = {
    ...base,
    source: 'offline-template',
    template: 'comb_priority_enc_4bit',
  } as const
  await expect(
    service.generateDraft({ ...options, clockMode: 'clocked' }),
  ).rejects.toThrow(/clock mode/)
  await expect(
    service.generateDraft({ ...options, targetContract: 'mpc66_v1' }),
  ).rejects.toThrow(/target contract/)
})

it('preflights only the generated design and respects opt-out', async () => {
  const assess = vi.fn(async () => ({ error: '体检暂不可用' }))
  const service = new DesktopRtlStudioService(undefined, assess)
  const input = {
    ...base,
    source: 'offline-template',
    template: 'sync_counter_8bit',
  } as const
  const draft = await service.generateDraft(input)
  expect(draft.ppa?.error).toContain('暂不可用')
  expect(assess).toHaveBeenCalledWith(
    expect.objectContaining({
      files: [{ path: expect.any(String), content: draft.files[0].content }],
      topModule: draft.topModule,
    }),
  )
  await service.generateDraft({ ...input, ppaPreflight: false })
  expect(assess).toHaveBeenCalledOnce()
}, 70000)

const good = { available: true, executed: true, passed: true, summary: 'ok' }
const failed = {
  ...good,
  passed: false,
  diagnostics: [
    {
      engine: 'slang' as const,
      severity: 'error' as const,
      message: 'missing ; active-key',
    },
  ],
}
const pass = { available: true, simulatorAvailable: true, passed: true, summary: 'PASS' }
const fail = {
  ...pass,
  passed: false,
  summary: 'FAIL active-key',
  output: 'private raw output',
  vcdTail: '$dumpvars raw VCD',
  diagnostics: {
    failureKind: 'compile' as const,
    summary: 'FAIL active-key',
    failedChecks: ['FAIL: /home/me/secret active-key'],
    xzSignals: ['y'],
    signals: [{ name: 'y', width: 1, transitions: 2, lastValue: 'X', hasUnknown: true }],
    tailEvents: [{ time: 2, changes: { y: 'X' } }],
  },
}
const fixed = {
  ...counter,
  files: counter.files.map((f) => ({ ...f, content: f.content + '\n// fixed' })),
}
const weakened = {
  ...counter,
  testbench: {
    ...counter.testbench,
    content: 'module ' + counter.testbenchTop + '; initial $finish; endmodule',
  },
}
function loop(...answers: unknown[]) {
  const request = vi
    .spyOn(probe, 'requestProviderCompletion')
    .mockResolvedValue(JSON.stringify(counter))
  for (const answer of answers)
    request.mockResolvedValueOnce(
      typeof answer === 'string' ? answer : JSON.stringify(answer),
    )
  const provider = new AiProviderGateway({
    turn: vi.fn().mockResolvedValue({
      key: 'active-key',
      config: { mode: 'byok', model: 'rtl', sourceKind: 'local-discovered' },
    }),
  })
  const verifyRtl = vi.fn().mockResolvedValue(good)
  const runSimulation = vi.fn().mockResolvedValue(pass)
  const service = new DesktopRtlStudioService(provider, undefined, {
    verifyRtl,
    runSimulation,
  })
  return { service, request, verifyRtl, runSimulation }
}
it('repairs Fastcheck before smoke simulation with redacted feedback', async () => {
  const { service, verifyRtl, runSimulation, request } = loop(counter, fixed)
  verifyRtl.mockResolvedValueOnce(failed)
  expect(await service.generateDraft(llm)).toMatchObject({
    readyToApply: true,
    verificationPassed: true,
    attempts: [
      { phase: 'initial', fastcheckErrorCount: 1, simulationRan: false },
      { phase: 'fastcheck_repair', simulationPassed: true },
    ],
  })
  expect(runSimulation).toHaveBeenCalledOnce()
  expect(request.mock.calls[1][1]).toContain('missing ; [REDACTED]')
})
it.each([
  weakened,
  { ...fixed, topModule: 'decoy' },
  { ...counter, files: [{ path: 'hack.v', content: 'initial $finish;' }] },
])(
  'rejects bypasses before checking and accepts a genuine later repair %#',
  async (bad) => {
    const { service, runSimulation, request } = loop(counter, bad, fixed)
    runSimulation.mockResolvedValueOnce(fail)
    const result = await service.generateDraft(llm)
    expect(result).toMatchObject({
      readyToApply: true,
      verificationPassed: true,
      testbench: counter.testbench,
      attempts: [
        { failureKind: 'compile' },
        { phase: 'simulation_repair', note: expect.stringContaining('拒绝') },
        { simulationPassed: true },
      ],
    })
    expect(runSimulation).toHaveBeenCalledTimes(2)
    expect(request.mock.calls[1][1]).toContain('simulationDiagnostics')
    expect(request.mock.calls[1][1]).toContain('"testbenchLocked":true')
    expect(request.mock.calls[1][1]).toContain('tailEvents')
    expect(request.mock.calls[2][1]).not.toMatch(
      /active-key|\/home|private raw|raw VCD|\$dumpvars raw/,
    )
  },
)
it('keeps the lock after compile failure followed by Fastcheck failure', async () => {
  const { service, verifyRtl, runSimulation } = loop(counter, fixed, weakened)
  runSimulation.mockResolvedValueOnce(fail)
  verifyRtl.mockResolvedValueOnce(good).mockResolvedValueOnce(failed)
  const result = await service.generateDraft({ ...llm, maxFixRounds: 100 })
  expect(result).toMatchObject({
    readyToApply: true,
    verificationPassed: false,
    testbench: counter.testbench,
    attempts: [
      { failureKind: 'compile' },
      { phase: 'simulation_repair', fastcheckPassed: false },
      { phase: 'fastcheck_repair', note: expect.stringContaining('削弱') },
    ],
  })
  expect(runSimulation).toHaveBeenCalledOnce()
})
it('preserves the last valid result after malformed repairs, with a bounded retry budget', async () => {
  const { service, request, runSimulation } = loop('invalid', counter, '{}')
  runSimulation.mockResolvedValue(fail)
  const result = await service.generateDraft(llm)
  expect(result.attempts).toHaveLength(3)
  expect(result.readyToApply).toBe(true)
  expect(result.verificationPassed).toBe(false)
  expect(JSON.stringify(result)).not.toContain('active-key')
  expect(request).toHaveBeenCalledTimes(3)
})
it('does not retry missing tools and honors an explicit simulation opt-out', async () => {
  const { service, request, runSimulation, verifyRtl } = loop()
  verifyRtl.mockResolvedValueOnce({ ...good, available: false, executed: false })
  runSimulation.mockResolvedValue({ ...pass, simulatorAvailable: false })
  expect((await service.generateDraft(llm)).verificationPassed).toBe(false)
  expect((await service.generateDraft(llm)).verificationPassed).toBe(false)
  expect(
    (await service.generateDraft({ ...llm, runSimulation: false })).verificationPassed,
  ).toBe(true)
  expect(request).toHaveBeenCalledTimes(3)
  expect(runSimulation).toHaveBeenCalledTimes(2)
})
it('blocks an invalid contract independently of verification and stops at zero retries', async () => {
  const { service, runSimulation } = loop()
  const result = await service.generateDraft({
    ...llm,
    targetContract: 'mpc66_v1',
    maxFixRounds: -1,
  })
  expect(result).toMatchObject({
    readyToApply: false,
    verificationPassed: false,
    attempts: [{ mpc66Passed: false }],
  })
  expect(runSimulation).not.toHaveBeenCalled()
})
it('aborts immediately on leaked secrets even in malformed repair output', async () => {
  const { service, request, verifyRtl } = loop(counter, 'malformed active-key')
  verifyRtl.mockResolvedValue(failed)
  await expect(service.generateDraft(llm)).rejects.toThrow(/模型请求失败/)
  expect(request).toHaveBeenCalledTimes(2)
})
it('injects only selected redacted project source and attaches disk previews', async () => {
  const { service, request } = loop()
  await writeStudioManifest(root)
  await writeFile(join(root, 'ecc.toml'), '[design]\ntop="old"\nrtl=["old.v"]')
  await writeFile(
    join(root, 'old.v'),
    'module selected; endmodule // active-key /home/owner/cache',
  )
  const result = await service.generateDraft({
    ...llm,
    mode: 'refine',
    projectRoot: root,
    targetFiles: ['old.v'],
  })
  expect(request.mock.calls[0][1]).toContain('module selected')
  expect(request.mock.calls[0][1]).not.toContain(root)
  expect(request.mock.calls[0][1]).not.toContain('/home/owner')
  expect(request.mock.calls[0][1]).not.toContain('active-key')
  expect(result.filePreviews).toHaveLength(2)
  expect(result.eccTomlPreview?.addedRtlFiles).toEqual([counter.files[0].path])
})
it('observes a portless bench, retries observer compilation failures and retains bounded oversized wave tails', async () => {
  const bin = join(root, 'simulator')
  const simple = {
    ...counter,
    testbench: {
      path: 'tb.v',
      content: 'module ' + counter.testbenchTop + '; initial $finish; endmodule',
    },
  }
  await writeFile(
    bin,
    [
      '#!/bin/sh',
      'echo "$*" >> "' + root + '/args"',
      'if [ "$3" = "__ecc_rtl_studio_vcd_observer" ]; then',
      'grep -q __ecc_tb __ecc_rtl_studio_vcd_observer.v || exit 2',
      'echo __ecc_rtl_studio_vcd_observer; exit 1; fi',
      "echo '$var wire 1 ! clk $end $enddefinitions $end #2 1!' > sim.vcd",
      'truncate -s 2100000 sim.vcd',
      'echo PASS',
      '',
    ].join('\n'),
    { mode: 0o755 },
  )
  const result = await runIsolatedSimulation(simple, async () => bin)
  expect(result).toMatchObject({
    passed: true,
    vcdOversized: true,
    diagnostics: {
      signals: [{ name: 'clk', lastValue: '1' }],
      waveformSummary: { truncated: true },
    },
  })
  expect(result.vcdTail).toHaveLength(2048)
  const args = await readFile(join(root, 'args'), 'utf8')
  expect(args).toContain('-s __ecc_rtl_studio_vcd_observer')
  expect(args).toContain('-s ' + counter.testbenchTop)
})

it('repairs the MPC66 interface before running the testbench', async () => {
  const mpc = offlineTemplate('mpc66_pwm_breather')
  const { service, request, runSimulation } = loop(counter, mpc)
  expect(
    await service.generateDraft({ ...llm, targetContract: 'mpc66_v1' }),
  ).toMatchObject({
    readyToApply: true,
    verificationPassed: true,
    attempts: [
      { mpc66Passed: false, simulationRan: false },
      { phase: 'mpc66_repair', mpc66Passed: true, simulationPassed: true },
    ],
  })
  expect(request.mock.calls[1][1]).toContain('mpc66Errors')
  expect(runSimulation).toHaveBeenCalledOnce()
})

it('runs final smoke checks after exhausted Fastcheck failures without reporting verification', async () => {
  const { service, verifyRtl, runSimulation } = loop()
  verifyRtl.mockResolvedValue(failed)
  expect(await service.generateDraft({ ...llm, maxFixRounds: 1 })).toMatchObject({
    readyToApply: true,
    verificationPassed: false,
    attempts: [
      { simulationRan: false },
      { simulationPassed: true, fastcheckPassed: false },
    ],
  })
  expect(runSimulation).toHaveBeenCalledOnce()
})

it('preserves concurrent edits to overwritten and newly created RTL on rollback', async () => {
  await writeFile(join(root, 'a.v'), 'original\r\n')
  const draft = [files[0], { path: 'created.v', content: 'new' }]
  await expect(
    applyDraftTransactionally({ projectRoot: root, files: draft }, async () => {
      await writeFile(join(root, 'a.v'), 'edited by another writer')
      await writeFile(join(root, 'replacement.v'), 'new')
      await rename(join(root, 'replacement.v'), join(root, 'created.v'))
      throw Error('failed')
    }),
  ).rejects.toThrow(/rollback/)
  expect(await readFile(join(root, 'a.v'), 'utf8')).toBe('edited by another writer')
  expect(await readFile(join(root, 'created.v'), 'utf8')).toBe('new')
})

it.each(['symlink', 'directory'])(
  'rejects a project replaced by a %s during the model turn',
  async (kind) => {
    const { service, request, verifyRtl } = loop()
    const projectRoot = join(root, 'project')
    const moved = join(root, 'moved')
    await mkdir(projectRoot)
    await writeStudioManifest(projectRoot)
    request.mockImplementationOnce(async () => {
      await rename(projectRoot, moved)
      if (kind === 'directory') {
        await mkdir(projectRoot)
        await writeStudioManifest(projectRoot)
      } else await symlink(moved, projectRoot)
      return JSON.stringify(counter)
    })
    await expect(service.generateDraft({ ...llm, projectRoot })).rejects.toThrow(
      'Project root changed',
    )
    expect(verifyRtl).not.toHaveBeenCalled()
  },
)

it('scrubs credentials and arbitrary host paths from all outbound fields before JSON encoding', async () => {
  const { service, request } = loop()
  await writeStudioManifest(root)
  await writeFile(
    join(root, 'selected.v'),
    'module selected; endmodule // password=diskPass /archive/host/private',
  )
  const draft = structuredClone(counter)
  draft.files[0].content +=
    '\n// secret=rtlSecret active-key C:\\confidential\\host\\model.v rtl/chip.v a / b'
  draft.testbench.content +=
    '\n// token="benchToken withSpaces" "/srv/user folder/hidden/log"'
  await service.generateDraft({
    ...llm,
    mode: 'refine',
    projectRoot: root,
    targetFiles: ['selected.v'],
    draft,
    prompt: 'active-key password=promptPass /custom/root/file C:\\special\\folder\\a.sv',
  })
  const prompt = request.mock.calls[0][1]
  expect(prompt).not.toMatch(
    /diskPass|archive|rtlSecret|active-key|confidential|benchToken|withSpaces|hidden|promptPass|custom|special/,
  )
  expect(prompt).toContain('rtl/chip.v a / b')
  expect(prompt).toContain('module selected')
  expect(prompt).toContain('[REDACTED]')
  expect(prompt).toContain('[PATH]')
})

it('rejects unsupported directives on round two without losing the accepted draft or locked testbench', async () => {
  const invalid = structuredClone(counter)
  invalid.files[0].content += '\n\x60define WIDTH 8'
  const { service, request, runSimulation } = loop(counter, invalid, fixed)
  runSimulation.mockResolvedValueOnce(fail)
  const result = await service.generateDraft(llm)
  expect(result).toMatchObject({
    verificationPassed: true,
    testbench: counter.testbench,
    files: fixed.files,
    attempts: [
      { simulationPassed: false },
      { note: expect.stringContaining('仿真指令'), simulationRan: false },
      { simulationPassed: true },
    ],
  })
  expect(request.mock.calls[2][1]).toContain('"testbenchLocked":true')
  expect(request.mock.calls[2][1]).toContain('Unsupported simulation directive')
  expect(request.mock.calls[2][1]).not.toContain('define WIDTH')
  expect(runSimulation).toHaveBeenCalledTimes(2)
  await expect(
    service.generateDraft({
      ...base,
      source: 'offline-template',
      mode: 'refine',
      draft: invalid,
    }),
  ).rejects.toThrow(/directive/)
})

it('requires structural success for verification and repairs a clock mismatch even after passing smoke tests', async () => {
  const comb = offlineTemplate('comb_priority_enc_4bit')
  const { service, request } = loop(comb, comb, counter)
  const input = { ...llm, clockMode: 'clocked' as const }
  expect(await service.generateDraft({ ...input, maxFixRounds: 0 })).toMatchObject({
    readyToApply: false,
    verificationPassed: false,
  })
  expect(await service.generateDraft(input)).toMatchObject({
    readyToApply: true,
    verificationPassed: true,
    attempts: [{ simulationPassed: true }, { phase: 'fastcheck_repair' }],
  })
  expect(request.mock.calls[2][1]).toContain('"clockMatches":false')
})

it.each([
  '[100ns] FAIL: mismatch',
  'dut ERROR: incorrect',
  'time=42 FATAL: stopped',
  'FAILURES=1',
  '2 failures',
  'FAILURE: mismatch',
  'ERROR: 0 != 1',
  '0 errors, 2 failures',
])('rejects %s even when followed by PASS', async (marker) => {
  const bin = join(root, 'fake-simulator')
  await writeFile(bin, '#!/bin/sh\necho "' + marker + '"\necho PASS\n', { mode: 0o755 })
  expect(await runIsolatedSimulation(counter, async () => bin)).toMatchObject({
    passed: false,
    diagnostics: {
      failureKind: expect.not.stringMatching(/^none$/),
      failedChecks: [marker],
    },
  })
})

it.each(['FAILURES=1', 'FAILURE: bad'])(
  'counts ANSI-colored %s before a standalone PASS',
  async (marker) => {
    const bin = join(root, 'fake-simulator')
    await writeFile(bin, '#!/bin/sh\necho "\x1b[31m' + marker + '\x1b[0m"\necho PASS\n', {
      mode: 0o755,
    })
    expect(await runIsolatedSimulation(counter, async () => bin)).toMatchObject({
      passed: false,
      summary: expect.stringContaining('失败检查 1 条'),
      diagnostics: {
        failedChecks: [marker],
        summary: expect.stringContaining('失败检查 1 条'),
      },
    })
  },
)

it.each([
  '0 errors, 0 failures',
  'errors: 0, failures: 0',
  'errors = 0, failures = 0',
  'no errors',
])('accepts %s before PASS', async (summary) => {
  const bin = join(root, 'fake-simulator')
  await writeFile(bin, '#!/bin/sh\necho "' + summary + '"\necho PASS\n', { mode: 0o755 })
  expect(await runIsolatedSimulation(counter, async () => bin)).toMatchObject({
    passed: true,
    diagnostics: { failureKind: 'none', failedChecks: [] },
  })
})

it.each(['module wrong; endmodule', 'module tb_sync_counter_8bit;'])(
  'skips an invalid initial testbench and lets the next round repair %s',
  async (content) => {
    const broken = {
      ...counter,
      testbench: { ...counter.testbench, content },
    }
    const { service, request, runSimulation } = loop(broken, counter)
    const result = await service.generateDraft({ ...llm, maxFixRounds: 1 })
    expect(result).toMatchObject({
      testbench: counter.testbench,
      verificationPassed: true,
      attempts: [
        { simulationRan: false, simulationPassed: null },
        { phase: 'fastcheck_repair', simulationPassed: true },
      ],
    })
    expect(request.mock.calls[1][1]).toContain('"testbenchFound":false')
    expect(request.mock.calls[1][1]).not.toContain('testbenchLocked')
    expect(runSimulation).toHaveBeenCalledOnce()
    expect(runSimulation).toHaveBeenCalledWith(counter)
  },
)

const compactDivision =
  'assign q = bus[7:0]/2; assign r = a /b; assign s = (a + b)/c/d; assign t = a /b /c; ' +
  'assign q = a /b + c/d; assign q = a /b/c + d/e;'
const chainedDivision =
  'assign q = a /b/c; out <= total /scale/factor; if (a /b/c > 0) ' +
  'assign q = total /data/width; assign q = a /b/c /d/e;'

const indexedDivision =
  'assign q = a /b/c[0]; assign q = a /b[0]/c[7:0]; assign q = a /b/c[0] /d[1]/e;'

it.each([
  ['C:\\Projects\\Vendor, PrivateChip.sv', '[PATH]'],
  ['C:\\Projects\\Vendor; PrivateChip.sv', '[PATH]'],
  ['/Users/Acme; Labs/PrivateProject/chip.v', '[PATH]'],
  ['C:\\Projects\\Vendor; Logic Design.sv', '[PATH]'],
  ['C:\\Projects\\Vendor; logic design.sv', '[PATH]'],
  ['c:\\Projects\\Vendor; logic design.SVH', '[PATH]'],
  ['/Users/Acme; Logic Labs/PrivateProject/chip.v', '[PATH]'],
  ['/Users/Acme; logic labs/PrivateProject/chip.v', '[PATH]'],
  ['path=/Users/a/dir; logic q;', 'path=[PATH]; logic q;'],
  ['Error (see /corp/private)', 'Error (see [PATH])'],
  ['Warning (from /corp/private)', 'Warning (from [PATH])'],
  ['Error(see /corp/private)', 'Error(see [PATH])'],
  ['warning(from /corp/private)', 'warning(from [PATH])'],
  ['Error: (see /corp/private)', 'Error: (see [PATH])'],
  ['foo(a /corp/private)', 'foo(a [PATH])'],
  ['Warning [from /corp/private]', 'Warning [from [PATH]]'],
  ['C:\\Projects\\Vendor; logic design.sv;', '[PATH];'],
  ['See /corp/dir[1]/file[0]', 'See [PATH]'],
  ['arr[/corp/private]', 'arr[[PATH]]'],
  [indexedDivision, indexedDivision],
  ...[
    'assign q = (a /b/c);',
    'out <= arr[i /b/c];',
    'case (a /b/c)',
    '(x + a /b/c)',
    '(a /b/c > 0)',
  ].map((rtl) => [rtl, rtl]),
  ['See /corp/private', 'See [PATH]'],
  ['Error (123) /corp/private', 'Error (123) [PATH]'],
  ['Error (1+2) /corp/private', 'Error (1+2) [PATH]'],
  ['status=1 See /corp/private', 'status=1 See [PATH]'],
  ['path=/corp/private', 'path=[PATH]'],
  ['assign x = y; // see /data/secret/chip.v', 'assign x = y; // see [PATH]'],
  ['assign x = y; // see /corp/private', 'assign x = y; // see [PATH]'],
  ['assign x = y; See /corp/private', 'assign x = y; See [PATH]'],
  ['path=/Users/a/dir; q <= x/y;', 'path=[PATH]; q <= x/y;'],
  ['See /Users/a/b.v; /Users/c/d.v', 'See [PATH]; [PATH]'],
  ['See /Users/a/dir; -I/opt/private', 'See [PATH]; -I[PATH]'],
  ['foo(a /b/c)', 'foo(a /b/c)'],
  ['arr[i /d/e]', 'arr[i /d/e]'],
  ['/Users/Jane/Design, Secret.v', '[PATH]'],
  ['/Users/Acme;Labs/PrivateProject/chip.v', '[PATH]'],
  ['/Users/Jane/Acme;Secret.v', '[PATH]'],
  ["/Acme;Labs (US)/O'Connor, IP/Secret.v", '[PATH]'],
  ['path=/Users/a/dir;assign q = x/y;', 'path=[PATH];assign q = x/y;'],
  ['// /Users/Jane/Design, Secret.v', '// [PATH]'],
  ['error in /corp/secret/chip.v', 'error in [PATH]'],
  ['See /Users/Acme;Labs/PrivateProject/chip.v', 'See [PATH]'],
  ['Failed in /Users/Jane/chip.v, line 10', 'Failed in [PATH], line 10'],
  ['path=/Users/a/dir; assign q = x/y;', 'path=[PATH]; assign q = x/y;'],
  ['assign q = a /home/private;', 'assign q = a [PATH];'],
  ['wire [7:0] y = (a + b) /c/d;', 'wire [7:0] y = (a + b) /c/d;'],
  [chainedDivision, chainedDivision],
  ['// ' + chainedDivision, '// ' + chainedDivision],
  ['\\\\server\\share', '[PATH]'],
  ["/Users/O'Connor/PrivateProject/chip.v", '[PATH]'],
  ['C:\\Program Files (x86)\\Vendor, Inc\\PrivateProject\\chip.sv', '[PATH]'],
  ['C:\\Program Files (x86)\\PrivateVendor\\chip.sv', '[PATH]'],
  ['/Users/Jane.Doe Smith/PrivateProject/chip.v', '[PATH]'],
  ['/Users/Jane Doe/My Projects/secret.v', '[PATH]'],
  ['C:\\Users\\Jane Doe\\private dir\\chip.sv', '[PATH]'],
  [
    '\\\\server\\share\\private\\design.v //server/share/private/design.v',
    '[PATH] [PATH]',
  ],
  [
    '-I/home/private/project/include -L/opt/secret/lib -isystem/var/private/inc --include=/home/private/defs.vh -I/include',
    '-I[PATH] -L[PATH] -isystem[PATH] --include=[PATH] -I[PATH]',
  ],
  ["See /Users/O'Connor/a.v, /Users/D'Angelo/b.v", 'See [PATH], [PATH]'],
  ['See C:\\foo\\a.v, C:\\bar\\b.v', 'See [PATH], [PATH]'],
  [
    "\"/Users/O'Connor/PrivateProject/chip.v\" '/opt/design/secret.v'",
    '"[PATH]" \'[PATH]\'',
  ],
  ["/Users/Jane Doe/Chip's design.sv:42", '[PATH]:42'],
  ['"/2" "/b" a/b/c //foo/bar', '"/2" "/b" a/b/c //foo/bar'],
  [compactDivision, compactDivision],
])(
  'redacts absolute paths while preserving expression and flag boundaries in %s',
  (input, expected) => {
    expect(redactHostPaths(input)).toBe(expected)
  },
)

it.each([
  {
    kind: 'punctuated filenames and directories',
    data: [
      'C:\\Projects\\Vendor; Logic Design.sv',
      'C:\\Projects\\Vendor; logic design.sv',
      '/Users/Acme; Logic Labs/PrivateProject/chip.v',
      '/Users/Acme; logic labs/PrivateProject/chip.v',
      'C:\\Projects\\Vendor; PrivateChip.sv',
      '/Users/Acme; Labs/PrivateProject/chip.v',
      'C:\\Projects\\Vendor, PrivateChip.sv',
      '/Users/Jane/Design, Secret.v',
      '/Users/Acme;Labs/PrivateProject/chip.v',
      '/Users/Jane/Acme;Secret.v',
    ].join('\n'),
    hidden:
      /Logic|Projects|Vendor|PrivateChip|Users|Jane|Design|Secret|Acme|Labs|PrivateProject|chip\.v/i,
    replacement: '[PATH]',
  },
  {
    kind: 'parenthesized diagnostics',
    data: 'Error (see /corp/private)\nWarning (from /corp/private)',
    hidden: /corp|private/i,
    replacement: 'Error (see [PATH])',
  },
  {
    kind: 'absolute paths following prose',
    data: 'See /corp/private',
    hidden: /corp|private/i,
    replacement: 'See [PATH]',
  },
  {
    kind: 'authorization headers',
    data: [
      'Authorization: Basic privateBasic==',
      'Authorization: Bearer privateBearer',
      'Proxy-Authorization: Token privateProxy',
      'Authorization: Digest username="privateUser", response="privateDigest"',
      'Authorization: AWS4-HMAC-SHA256 Credential=privateAWS, Signature=privateSignature',
    ].join('\n'),
    hidden: /private|Basic|Bearer|Digest|AWS4-HMAC-SHA256/i,
    replacement: '[REDACTED]',
  },
  {
    kind: 'prefixed credentials',
    data: [
      'DB_PASSWORD=privateDb',
      'APP_SECRET="private app credentialTail"',
      "MY_API_TOKEN='private api credentialTail'",
      'AWS_SECRET_ACCESS_KEY=privateAccess',
      'PRIVATE_KEY=privateMaterial',
      '"ACCESS_TOKEN": "private token credentialTail"',
      'AUTH_COOKIE=privateCookie',
    ].join('\n'),
    hidden: /private|credentialTail/i,
    replacement: '[REDACTED]',
  },
  {
    kind: 'network shares',
    data: '\\\\server\\share\\private\\design.v\n//server/share/private/design.v',
    hidden: /server|share|private|design\.v/i,
    replacement: '[PATH]',
  },
  {
    kind: 'apostrophes in POSIX paths',
    data: "/Users/O'Connor/PrivateProject/chip.v",
    hidden: /Users|Connor|PrivateProject|chip\.v/i,
    replacement: '[PATH]',
  },
  {
    kind: 'commas in Windows paths',
    data: 'C:\\Program Files (x86)\\Vendor, Inc\\PrivateProject\\chip.sv',
    hidden: /Program Files|x86|Vendor|\bInc\b|PrivateProject|chip\.sv/i,
    replacement: '[PATH]',
  },
  {
    kind: 'parenthesized Windows paths',
    data: 'C:\\Program Files (x86)\\PrivateVendor\\chip.sv',
    hidden: /Program Files|x86|PrivateVendor|chip\.sv/i,
    replacement: '[PATH]',
  },
  {
    kind: 'dotted POSIX directories with spaces',
    data: '/Users/Jane.Doe Smith/PrivateProject/chip.v',
    hidden: /Users|Jane|Doe|Smith|PrivateProject|\/PrivateProject\/chip\.v/i,
    replacement: '[PATH]',
  },
  {
    kind: 'compiler flags with absolute paths',
    data: [
      '-I/home/private/project/include',
      '-L/opt/secret/lib',
      '-isystem/var/private/inc',
      '--include=/home/private/defs.vh',
    ].join('\n'),
    hidden: /\/home|\/opt|\/var|private|secret|\/include|\/lib|\/inc|defs\.vh/i,
    replacement: '[PATH]',
  },
  {
    kind: 'unquoted host paths with spaces',
    data: '/Users/Jane Doe/My Projects/secret.v\nC:\\Users\\Jane Doe\\private dir\\chip.sv',
    hidden: /Users|Jane|Doe|Projects|secret\.v|private dir|chip\.sv/i,
    replacement: '[PATH]',
  },
])(
  'scrubs $kind from every field in the serialized HTTP repair request',
  async ({ data, hidden, replacement }) => {
    const bodies: string[] = []
    const payload = [
      'rtl/chip.v a / b count / 2',
      compactDivision,
      chainedDivision,
      indexedDivision,
      data,
    ].join('\n')
    await writeStudioManifest(root)
    await writeFile(join(root, 'selected.v'), payload)
    const candidate = structuredClone(counter)
    const comment = '\n// ' + payload.replaceAll('\n', '\n// ')
    candidate.files[0].content += comment
    candidate.testbench.content += comment
    const server = createServer(async (req, res) => {
      let body = ''
      for await (const chunk of req) body += chunk
      bodies.push(body)
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(candidate) } }],
        }),
      )
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    try {
      const address = server.address()
      if (!address || typeof address === 'string') throw Error('Invalid server')
      const service = studio('http://127.0.0.1:' + address.port + '/v1', 'local_only', {
        verifyRtl: vi
          .fn()
          .mockResolvedValueOnce({
            ...failed,
            diagnostics: [{ ...failed.diagnostics[0], message: payload }],
          })
          .mockResolvedValue(good),
        runSimulation: vi.fn().mockResolvedValue(pass),
      })
      await service.generateDraft({
        ...llm,
        projectRoot: root,
        targetFiles: ['selected.v'],
        prompt: payload,
        maxFixRounds: 1,
      })
      expect(bodies).toHaveLength(2)
      const serialized = JSON.parse(bodies[1]).messages[0].content
      const task = JSON.parse(serialized.slice(serialized.lastIndexOf('\n') + 1))
      for (const value of [
        task.prompt,
        task.projectSources[0].content,
        task.previousDraft.files[0].content,
        task.previousDraft.testbench.content,
        task.feedback.fastcheckErrors[0].message,
      ]) {
        expect(value).toContain('rtl/chip.v a / b count / 2')
        expect(value).toContain(compactDivision)
        expect(value).toContain(chainedDivision)
        expect(value).toContain(indexedDivision)
        expect(value).toContain(replacement)
        expect(value.replace('rtl/chip.v', '')).not.toMatch(hidden)
      }
    } finally {
      server.close()
    }
  },
)
