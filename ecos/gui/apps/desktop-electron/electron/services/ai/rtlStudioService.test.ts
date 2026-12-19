import {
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
function studio(baseUrl: string, egressPolicy = 'local_only') {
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
  return new DesktopRtlStudioService(new AiProviderGateway(profiles))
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
it('rejects external HDL file I/O', async () => {
  await expect(
    runIsolatedSimulation({
      ...counter,
      testbench: { path: 'tb.v', content: '$fopen("/tmp/bad");' },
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
