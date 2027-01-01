import type { EcosupEvent, EcosupState } from '@ecos-studio/shared'
import { inspectIncompatibleStudioProfile } from './ecosupMigration'
import { compareReleaseVersions } from './ecosupUpdates'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  symlinkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
  rmSync,
} from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  EXPECTED_ECC_BUNDLE_VERSION as version,
  EXPECTED_ECC_COMMIT as commit,
} from '@ecos-studio/shared'
import { EcosupClient, parseEvent } from './ecosupClient'
import { legacyBinding, managedBinding } from './ecosupDiscovery'
import { PdkTierService, missingTier, validateRequest } from './pdkTierService'
const tmp: string[] = []
function fake(body: string) {
  const dir = mkdtempSync(join(tmpdir(), 'ecosup-'))
  tmp.push(dir)
  const file = join(dir, 'ecosup')
  writeFileSync(file, '#!/bin/sh\n' + body, { mode: 0o755 })
  return { dir, file, client: new EcosupClient(file) }
}
afterEach(() => {
  for (const dir of tmp.splice(0)) rmSync(dir, { recursive: true, force: true })
})
const digest = 'd'.repeat(64)
const identity = {
  version,
  commit,
  cli_protocol_version: 2,
  schema_version: 2,
  workspace_schema_version: 3,
  pdk_schema: 'ics55-v2',
  supported_pdk_profiles: ['lite', 'standard', 'full', 'ccs'].map((t) => 'ics55-9t-' + t),
}
const complete = { protocol_version: 1, event: 'complete', ok: true }
it('streams split lines, mirror failover, stages and a final unterminated line', async () => {
  const { client } = fake(`printf '{"protocol_ver'
echo 'sion":1,"event":"download_progress","component_id":"ecc","mirror_id":"cn-cnb","downloaded_bytes":1,"total_bytes":2,"speed_bps":3,"resumed":true}'
echo '{"protocol_version":1,"event":"mirror_switch","component_id":"ecc","from_mirror":"cn-cnb","to_mirror":"cn-oss","reason":"503"}'
echo '{"protocol_version":1,"event":"stage","phase":"verify","component_id":"ecc"}'
printf '%s' '${JSON.stringify(complete)}'`)
  const events: string[] = []
  await client.run(['install'], (event) => events.push(event.event))
  expect(events).toEqual(['download_progress', 'mirror_switch', 'stage', 'complete'])
})
it('rejects invalid versions, partial output, errors, nonzero exits and cancellation', async () => {
  expect(() => parseEvent('{"protocol_version":2,"event":"complete","ok":true}')).toThrow(
    'Invalid ecosup protocol',
  )
  expect(() => parseEvent('{"protocol_version":1,"event":"plan"}')).toThrow(
    'Invalid ecosup protocol',
  )
  for (const body of [
    'exit 0',
    'echo invalid',
    `echo '${JSON.stringify(complete)}'; exit 1`,
    `echo '{"protocol_version":1,"event":"error","message":"bad","code":"SHA_MISMATCH","recoverable":true,"previous_active_preserved":true}'`,
  ]) {
    await expect(fake(body).client.run(['doctor'], vi.fn())).rejects.toThrow(
      /Incomplete|JSON|status 1|SHA_MISMATCH/,
    )
  }
  await expect(
    fake('exit 0').client.run(['list'], vi.fn(), AbortSignal.abort()),
  ).rejects.toThrow(/abort/i)
})
it('validates one-click tiers without running install_hint as a shell command', () => {
  expect(() => validateRequest({ action: 'add', tier: 'extra; echo' })).toThrow(
    'Invalid ecosup request',
  )
  expect(
    missingTier(
      JSON.stringify({
        missing_pdk_tier: 'ics55-9t-nldm-sta',
        missing_files: ['x'],
        install_hint: 'rm',
      }),
    ),
  ).toEqual({ tier: 'standard', files: ['x'] })
  expect(missingTier('[{"missing_pdk_tier":"ics55-9t-ccs-hvt-ss"}]')?.tier).toBe('ccs')
})
it('resolves a signed plan, binds verified trees and augments only the Studio profile', async () => {
  const plan = {
    protocol_version: 1,
    event: 'plan',
    download_bytes: 195,
    reused_bytes: 126,
    required_disk_bytes: 400,
    available_disk_bytes: 1000,
    snapshot_digest: digest,
  }
  const active = { ...complete, profile: 'studio-' + version, snapshot_digest: digest }
  const { dir, file } = fake('')
  function view(tier: string, hash: string) {
    const pdk_root = join(dir, 'data/views/pdk', hash)
    const pdk_profile = 'ics55-9t-' + tier
    mkdirSync(pdk_root, { recursive: true })
    writeFileSync(
      join(pdk_root, '.ecos-view.json'),
      JSON.stringify({
        schema_version: 1,
        kind: 'pdk',
        pdk_profile,
        view_sha256: hash,
      }),
    )
    return { pdk_root, pdk_profile }
  }
  const components: Record<string, { tree_sha256: string }> = {}
  const trees: Record<string, string> = {}
  for (const [id, key] of [
    ['ecos-agent', '1'],
    ['ecc-fe', '2'],
    ['slang', '3'],
    ['verilator', '4'],
  ] as const) {
    const hash = key.repeat(64)
    const root = join(dir, 'data/trees', hash)
    components[id] = { tree_sha256: hash }
    trees[id] = hash
    mkdirSync(join(root, 'bin'), { recursive: true })
    writeFileSync(
      join(root, '.ecos-complete.json'),
      JSON.stringify({
        schema_version: 1,
        component_id: id,
        tree_sha256: hash,
        ownership: 'managed',
      }),
    )
    writeFileSync(join(root, id === 'ecos-agent' ? 'bin' : '', id), '#!/bin/sh\n', {
      mode: 0o755,
    })
  }
  const standard = view('standard', 'a'.repeat(64))
  const full = view('full', 'b'.repeat(64))
  writeFileSync(
    file,
    `#!/bin/sh
echo "$@" >> "$ECOS_HOME/calls"
case "$*" in
  *status*cli*) echo '${JSON.stringify({ ...active, profile: 'cli-stable', ...standard })}';;
  *resolve*) echo '${JSON.stringify(plan)}';;
  *verify-manifest*) echo '${JSON.stringify({ ...complete, digest })}';;
  *install*--with-agent*) echo '${JSON.stringify({ ...active, ...standard, trees })}';;
  *install*) echo '${JSON.stringify({ ...active, ...standard })}';;
  *add*) echo '${JSON.stringify({ ...active, ...full, ccs: ['all'] })}';;
  *) echo '${JSON.stringify(complete)}';;
esac`,
  )
  const tree = join(dir, 'data/trees', digest)
  mkdirSync(tree, { recursive: true })
  mkdirSync(join(dir, 'data/snapshots'))
  writeFileSync(join(tree, 'ecc'), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(
    join(tree, '.ecos-complete.json'),
    JSON.stringify({ schema_version: 1, tree_sha256: digest, ownership: 'managed' }),
  )
  const compatibility = {
    ...identity,
    ecc_commit: commit,
    ecc_version: version,
    pdk_supported_profiles: identity.supported_pdk_profiles,
  }
  writeFileSync(
    join(dir, 'data/snapshots', digest + '.json'),
    JSON.stringify({
      kind: 'snapshot',
      payload: {
        compatibility,
        components: { ...components, ecc: { tree_sha256: digest, commit } },
      },
    }),
  )
  const activate = vi.fn()
  const service = new PdkTierService({
    env: { ECOS_HOME: dir, ECOSUP_BIN: file },
    mirror: async () => 'cnb',
    emit: vi.fn(),
    busy: () => false,
    activate,
  })
  const cliPointer = join(dir, 'state/active/cli.json')
  const bindingId = 'e'.repeat(64)
  mkdirSync(join(dir, 'state/active'), { recursive: true })
  mkdirSync(join(dir, 'state/bindings'), { recursive: true })
  const receipt = JSON.stringify({
    profile: 'cli-stable',
    snapshot_digest: digest,
    binding: bindingId,
  })
  writeFileSync(cliPointer, receipt)
  writeFileSync(
    join(dir, 'state/bindings', bindingId + '.json'),
    JSON.stringify({
      profile: 'cli-stable',
      snapshot_digest: digest,
      trees,
      env: { PATH: '/unsafe' },
    }),
  )
  await service.discover()
  expect(await service.run({ action: 'status' })).toMatchObject({
    profile: 'studio-' + version,
    tier: 'standard',
  })
  expect(readFileSync(cliPointer, 'utf8')).toBe(receipt)
  expect(activate.mock.calls[0][0].env.ECOS_AGENT_BIN).toBe(
    join(dir, 'data/trees', trees['ecos-agent'], 'bin/ecos-agent'),
  )
  expect(activate.mock.calls[0][0].env.PATH).toBeUndefined()
  await expect(service.run({ action: 'install', tier: 'standard' })).rejects.toThrow(
    'Preview',
  )
  await service.run({ action: 'resolve', tier: 'standard' })
  expect(await service.run({ action: 'install', tier: 'standard' })).toMatchObject({
    tier: 'standard',
    snapshot: digest,
  })
  const command = join(tree, 'ecc')
  const job = service.launch(command)
  expect(job.args?.slice(0, 5)).toEqual([
    'exec',
    '--snapshot',
    digest,
    '--',
    '/usr/bin/env',
  ])
  expect(job.args?.at(-1)).toBe(command)
  service.report('{"missing_pdk_tier":"ics55-9t-nldm-extra"}')
  expect((await service.run({ action: 'status' })).missing).toBe('extra')
  const studioPointer = join(dir, 'state/active/studio.json')
  writeFileSync(studioPointer, JSON.stringify({ ...active, binding: bindingId }))
  expect(await service.run({ action: 'add', tier: 'extra' })).toMatchObject({
    tier: 'full',
    ccs: true,
    missing: undefined,
  })
  rmSync(studioPointer)
  expect(job.args).toContain('ECC_PDK_ROOT=' + standard.pdk_root)
  expect(service.launch(command).args).toContain('ECC_PDK_ROOT=' + full.pdk_root)
  await service.run({ action: 'doctor' })
  await service.run({ action: 'list' })
  expect(() => validateRequest({ action: 'install', withAgent: 'true' })).toThrow(
    'Invalid',
  )
  expect(() => validateRequest({ action: 'resolve', withCpuSim: 1 })).toThrow('Invalid')
  await service.run({
    action: 'resolve',
    tier: 'full',
    withAgent: true,
    withCpuSim: true,
  })
  await expect(
    service.run({ action: 'install', tier: 'full', withAgent: true }),
  ).rejects.toThrow('Preview')
  const guided = await service.run({ action: 'install', withAgent: true })
  const agent = join(dir, 'data/trees', trees['ecos-agent'], 'bin/ecos-agent')
  expect(guided.agentExecutable).toBe(agent)
  const frontend = join(dir, 'data/trees', trees['ecc-fe'])
  expect(activate.mock.lastCall?.[0].env).toMatchObject({
    ECOS_AGENT_BIN: agent,
    ECOS_ECC_BIN: command,
    ECOS_FE_CLI: join(frontend, 'ecc-fe'),
    ECOS_FE_COMPILER_ROOT: frontend,
    CHIPCOMPILER_ECC_FE_ROOT: frontend,
    ECOS_SLANG: join(dir, 'data/trees', trees.slang, 'slang'),
    ECOS_VERILATOR: join(dir, 'data/trees', trees.verilator, 'verilator'),
    ECC_PDK_ROOT: standard.pdk_root,
  })
  expect(activate.mock.lastCall?.[0].tools).toMatchObject({
    ecc: { name: 'ecc', path: tree, executable: command },
    'ecos-agent': {
      name: 'ecos-agent',
      path: join(dir, 'data/trees', trees['ecos-agent']),
      executable: agent,
    },
    'ecc-fe': {
      name: 'ecc-fe',
      path: frontend,
      executable: join(frontend, 'ecc-fe'),
    },
    slang: {
      name: 'slang',
      path: join(dir, 'data/trees', trees.slang),
      executable: join(dir, 'data/trees', trees.slang, 'slang'),
    },
    verilator: {
      name: 'verilator',
      path: join(dir, 'data/trees', trees.verilator),
      executable: join(dir, 'data/trees', trees.verilator, 'verilator'),
    },
  })
  const callsBeforeRediscover = activate.mock.calls.length
  await service.rediscover()
  expect(activate.mock.calls.length).toBe(callsBeforeRediscover)
  writeFileSync(join(dir, 'data/trees', trees['ecos-agent'], '.ecos-complete.json'), '{}')
  await expect(service.run({ action: 'install', withAgent: true })).rejects.toThrow(
    'Incomplete ecos-agent',
  )
  const calls = readFileSync(join(dir, 'calls'), 'utf8')
  expect(calls).toContain('--pdk-profile full --with-agent --with-cpu-sim')
  expect(calls).toMatch(/resolve .*--pdk-profile full --with-agent\n/)
  const lines = calls.split('\n')
  const flags = '--profile studio --channel alpha --version v' + version
  expect(lines).toContain(
    `--json --mirror cn install ${flags} --pdk-profile full --with-agent --expected-snapshot ${digest}`,
  )
  expect(lines).toContain(
    `--json --offline install ${flags} --pdk-profile standard --with-agent --expected-snapshot ${digest}`,
  )
  expect(lines).toContain(
    `--json --mirror cn pdk add extra --profile studio --expected-binding ${bindingId}`,
  )
  expect(calls).not.toMatch(/install .*--with-cpu-sim/)
  expect(calls).toContain('--json --offline install --profile studio')
  expect(calls).toContain('--json --mirror cn pdk add extra --profile studio')
  expect(calls).toContain('doctor --verify-integrity')
  expect(calls).toContain('list --all')
  expect(activate.mock.calls[0][0].env.ECOS_PROFILE).toBe('studio-' + version)
})
it('checks the executable independently and never writes to legacy CLI installations', async () => {
  const { dir } = fake('')
  const data = join(dir, '.local/share/ecc')
  const bin = join(data, 'v' + version)
  const config = join(dir, '.config/ecc')
  mkdirSync(config, { recursive: true })
  mkdirSync(join(bin, '_internal'), { recursive: true })
  const receipt = JSON.stringify({
    provider: { format: 1, name: 'ecos-release' },
    version,
    data_root: data,
    install_prefix: '/tmp/untrusted',
  })
  writeFileSync(join(config, 'ecc-receipt.json'), receipt)
  const command = join(bin, 'ecc')
  writeFileSync(command, '#!/bin/sh\necho bad\n', { mode: 0o755 })
  expect(await legacyBinding({ HOME: dir })).toBeUndefined()
  writeFileSync(command, `#!/bin/sh\necho '${JSON.stringify(identity)}'\n`)
  expect((await legacyBinding({ HOME: dir }))?.bin).toBe(bin)
  expect(readFileSync(join(config, 'ecc-receipt.json'), 'utf8')).toBe(receipt)
})

it('rejects a same-version incompatible commit, missing capabilities, doctor or PDK failure', async () => {
  const { dir, file } = fake('')
  const { runSelfCheck } = await import('../cliSelfCheck')
  const { spawn } = await import('node:child_process')
  for (const [payload, fail] of [
    [{ ...identity, commit: '0'.repeat(40) }, ''],
    [{ ...identity, supported_pdk_profiles: [] }, ''],
    [{ ...identity, commands: [] }, ''],
    [{ ...identity, workspace_schema_version: 2 }, ''],
    [identity, 'doctor'],
    [identity, 'pdk'],
  ] as const) {
    writeFileSync(
      file,
      `#!/bin/sh
if [ "$1" = "${fail}" ]; then exit 1; fi
echo '${JSON.stringify(payload)}'
`,
    )
    const check = await runSelfCheck(
      spawn as unknown as import('../cliSelfCheck').CliSpawnLike,
      file,
      { ECC_PDK_ROOT: dir },
      3000,
      version,
    )
    expect(check.ok).toBe(false)
  }
})

const previewEvent = {
  protocol_version: 1,
  event: 'plan',
  snapshot_digest: digest,
  download_bytes: 99,
  reused_bytes: 0,
  required_disk_bytes: 100,
  available_disk_bytes: 200,
  components: [{ id: 'ecc', action: 'download', bytes: 99 }],
  disk_ok: true,
  cache_available_bytes: 500,
}

function setupStudio(busy: () => boolean = () => false) {
  const { dir, file } = fake('')
  const active = {
    ...complete,
    profile: 'studio-' + version,
    snapshot_digest: digest,
    ecc_only: true,
  }
  const tree = join(dir, 'data/trees', digest)
  const pointer = join(dir, 'state/active/studio.json')
  const snapshot = join(dir, 'data/snapshots', digest + '.json')
  for (const folder of [
    tree,
    join(dir, 'state/active'),
    join(dir, 'state/bindings'),
    join(dir, 'data/snapshots'),
  ])
    mkdirSync(folder, { recursive: true })
  writeFileSync(join(tree, 'ecc'), '#!/bin/sh\n', { mode: 0o755 })
  writeFileSync(
    join(tree, '.ecos-complete.json'),
    JSON.stringify({ schema_version: 1, tree_sha256: digest, ownership: 'managed' }),
  )
  const payload = {
    release_tag: 'v' + version,
    compatibility: {
      ...identity,
      ecc_commit: commit,
      ecc_version: version,
      pdk_supported_profiles: identity.supported_pdk_profiles,
    },
    components: { ecc: { tree_sha256: digest, commit } },
  }
  writeFileSync(snapshot, JSON.stringify({ kind: 'snapshot', payload }))
  const calls = () => readFileSync(join(dir, 'calls'), 'utf8')
  const respond = (
    install: string,
    resolve = 'echo ' + quote(previewEvent),
    proof = digest,
    status: object = active,
  ) =>
    writeFileSync(
      file,
      `#!/bin/sh
echo "$@" >> "$ECOS_HOME/calls"
case "$*" in
  *resolve*) ${resolve};;
  *verify-manifest*) echo ${quote({ ...complete, digest: proof })};;
  *install*|*"pdk add"*) ${install};;
  *status*) echo ${quote(status)};;
  *) exit 1;;
esac`,
    )
  const success = 'echo ' + quote(active)
  respond(success)
  const activate = vi.fn()
  const events: EcosupEvent[] = []
  const service = new PdkTierService({
    env: { ECOS_HOME: dir, ECOSUP_BIN: file },
    activate,
    emit: (event) => events.push(event),
    busy,
    mirror: async () => 'github',
  })
  const states = () =>
    events.flatMap((event) => (event.event === 'state' ? [event.state] : []))
  return {
    service,
    events,
    states,
    activate,
    respond,
    dir,
    file,
    pointer,
    snapshot,
    success,
    calls,
    active,
  }
}

function quote(value: unknown) {
  return "'" + JSON.stringify(value) + "'"
}

it('rejects child state injection, unsafe components and inconsistent install identities', async () => {
  for (const event of [
    { protocol_version: 1, event: 'state', state: {} },
    { ...previewEvent, disk_ok: 1 },
    { ...previewEvent, cache_available_bytes: -2 },
    { ...previewEvent, components: {} },
    ...[
      { id: 'abc', action: 'download', bytes: -1 },
      { id: 2, action: 'reuse', bytes: 1 },
      { id: 'abc', action: 'run', bytes: 1 },
    ].map((c) => ({ ...previewEvent, components: [c] })),
  ])
    expect(() => parseEvent(JSON.stringify(event))).toThrow('Invalid ecosup')
  const { client } = fake('echo ' + quote(previewEvent))
  await expect(
    client.run(['install'], vi.fn(), undefined, 'a'.repeat(64)),
  ).rejects.toThrow('Snapshot changed')
})

it('resets progress on the install plan, tracks absolute bytes and locks activation', async () => {
  const { service, respond, success, states } = setupStudio()
  const progress = {
    event: 'download_progress',
    component_id: 'ecc',
    mirror_id: 'a',
    downloaded_bytes: 4,
    total_bytes: 10,
    speed_bps: 9,
    resumed: false,
  }
  const stream = [
    {
      ...previewEvent,
      download_bytes: 30,
      components: [
        { id: 'ecc', action: 'download', bytes: 10 },
        { id: 'fe', action: 'download', bytes: 20 },
        { id: 'reuse', action: 'reuse', bytes: 55 },
      ],
    },
    progress,
    { ...progress, downloaded_bytes: 8 },
    { ...progress, component_id: 'fe', total_bytes: 20 },
    {
      event: 'mirror_switch',
      component_id: 'ecc',
      from_mirror: 'a',
      to_mirror: 'b',
      reason: 'retry',
    },
    { ...progress, downloaded_bytes: 42 },
    ...['verify', 'extract', 'materialize', 'probe', 'self_check', 'activate'].map(
      (phase) => ({ event: 'stage', phase, component_id: 'ecc' }),
    ),
  ]
  respond(
    [
      ...stream.map((event) => 'echo ' + quote({ ...event, protocol_version: 1 })),
      success,
    ].join('\n'),
  )
  const preview = await service.run({ action: 'resolve' })
  expect(preview.preview?.cacheAvailableBytes).toBe(500)
  const done = await service.run({
    action: 'install',
    origin: 'suite',
    planId: preview.preview?.planId,
  })
  const snapshots = states()
  expect(snapshots.map((state) => state.revision)).toEqual(
    snapshots.map((_, index) => index + 1),
  )
  const tasks = snapshots.flatMap((state) =>
    state.activeTask?.operation === 'install' ? [state.activeTask] : [],
  )
  const downloading = tasks.filter((task) => task.phase === 'downloading')
  expect(downloading.map((task) => task.downloadedBytes)).toEqual([4, 8, 12, 4, 14])
  expect(downloading[3]).toMatchObject({
    totalBytes: 30,
    origin: 'suite',
    components: {
      ecc: { downloadedBytes: 0, mirrorId: 'b' },
      reuse: { status: 'reused' },
    },
  })
  expect(tasks.slice(-8).map((task) => task.phase)).toEqual([
    'verifying',
    'extracting',
    'materializing',
    'self_check',
    'self_check',
    'activating',
    'binding',
    'binding',
  ])
  expect(tasks.slice(-3).every((task) => !task.cancellable)).toBe(true)
  expect(done.activeTask).toBeUndefined()
  expect(done.lastResult?.outcome).toBe('succeeded')
})

it.each(['unchanged', 'switched', 'broken'])(
  'waits for child close and verifies a %s active pointer on cancellation',
  async (kind) => {
    const { service, respond, states, active, activate, dir } = setupStudio()
    const changed =
      kind === 'unchanged'
        ? ''
        : 'echo ' + quote(active) + ' > "$ECOS_HOME/state/active/studio.json"'
    if (kind === 'broken') activate.mockRejectedValueOnce(new Error('shim failed'))
    respond(`${changed}
trap 'echo exited > "$ECOS_HOME/exited"; exit 1' TERM
echo ${quote(previewEvent)}
while :; do :; done`)
    await service.run({ action: 'resolve' })
    const installing = service.run({ action: 'install' })
    await vi.waitFor(() =>
      expect(states().at(-1)?.activeTask).toMatchObject({
        operation: 'install',
        plan: { snapshotDigest: digest },
      }),
    )
    const taskId = states().at(-1)?.activeTask?.taskId
    expect(
      (await service.run({ action: 'cancel', taskId: 'other' })).activeTask?.cancellable,
    ).toBe(true)
    expect((await service.run({ action: 'cancel', taskId })).activeTask).toMatchObject({
      phase: 'cancelling',
      cancellable: false,
    })
    const result = await installing
    expect(readFileSync(join(dir, 'exited'), 'utf8').trim()).toBe('exited')
    expect(result.lastResult).toMatchObject({
      taskId,
      previousActivePreserved: kind === 'unchanged',
      outcome:
        kind === 'unchanged'
          ? 'cancelled'
          : kind === 'switched'
            ? 'succeeded'
            : 'needs_recovery',
    })
  },
)

it('preserves the last good binding and withholds completion if activation fails', async () => {
  const { service, events, activate, respond, active } = setupStudio()
  await service.run({ action: 'resolve' })
  await service.run({ action: 'install' })
  await service.run({ action: 'resolve', tier: 'full' })
  activate.mockRejectedValueOnce(new Error('shim failed'))
  respond(
    'echo ' +
      quote({
        ...active,
        pdk_profile: 'ics55-9t-full',
        pdk_root: '/tmp',
        ownership: 'shared-readonly',
      }),
  )
  events.length = 0
  await expect(service.run({ action: 'install', tier: 'full' })).rejects.toThrow(
    'shim failed',
  )
  expect((await service.run({ action: 'status' })).lastResult?.outcome).toBe(
    'needs_recovery',
  )
  expect((await service.run({ action: 'status' })).tier).toBeUndefined()
  expect(events.some((event) => event.event === 'complete')).toBe(false)
})

it.each(['managed', 'shared-readonly'])(
  'migrates %s preferences without consuming old paths',
  async (ownership) => {
    const { service, pointer, dir, calls, activate } = setupStudio()
    const profile = 'studio-0.0.1',
      binding = 'a'.repeat(64)
    writeFileSync(pointer, JSON.stringify({ profile, binding, snapshot_digest: digest }))
    writeFileSync(
      join(dir, 'state/bindings', binding + '.json'),
      JSON.stringify({
        profile,
        release_tag: 'v0.0.1',
        snapshot_digest: digest,
        ownership,
        pdk_profile: 'ics55-9t-full',
        pdk_root: '/external',
        ccs: ['all', 12],
        trees: { 'ecos-agent': 'old', 'riscv-toolchain': 'old' },
        env: { ECOS_ECC_BIN: '/unsafe' },
      }),
    )
    await service.discover()
    const state = await service.run({ action: 'status' })
    expect(state.discovery?.kind).toBe('migration_required')
    expect(state.migration).toMatchObject({
      previousVersion: '0.0.1',
      tier: 'full',
      ccs: ['all'],
      withAgent: true,
      withCpuSim: true,
      ownership,
    })
    expect(JSON.stringify(state)).not.toContain('/unsafe')
    expect(activate).not.toHaveBeenCalled()
    const plan = await service.run({ action: 'resolve', origin: 'migration' })
    expect(plan.preview?.selection).toMatchObject({
      tier: 'full',
      withAgent: true,
      withCpuSim: true,
    })
    await service.run({
      action: 'install',
      origin: 'migration',
      planId: plan.preview?.planId,
    })
    for (const line of calls()
      .split('\n')
      .filter((call) => /resolve|install/.test(call))) {
      expect(line.includes('--pdk-profile full')).toBe(ownership === 'managed')
      expect(line).toContain('--with-agent --with-cpu-sim')
      expect(line).not.toMatch(/unsafe|external|standard/)
    }
  },
)

it('rejects traversal in old pointers and identifies an incompatible CLI before offline adoption', async () => {
  const { service, dir, pointer, activate } = setupStudio()
  writeFileSync(pointer, JSON.stringify({ profile: 'studio-0.1', binding: '../old' }))
  expect(await inspectIncompatibleStudioProfile(join(dir, 'state'))).toBeUndefined()
  const id = 'a'.repeat(64)
  const old = { profile: 'studio-0.1' }
  writeFileSync(join(dir, 'old.json'), JSON.stringify(old))
  symlinkSync(join(dir, 'old.json'), join(dir, 'state/bindings', id + '.json'))
  writeFileSync(pointer, JSON.stringify({ ...old, binding: id }))
  expect(await inspectIncompatibleStudioProfile(join(dir, 'state'))).toBeUndefined()
  rmSync(pointer)
  const cli = { profile: 'cli-stable', binding: 'b'.repeat(64), snapshot_digest: digest }
  writeFileSync(join(dir, 'state/active/cli.json'), JSON.stringify(cli))
  writeFileSync(
    join(dir, 'state/bindings', cli.binding + '.json'),
    JSON.stringify({ ...cli, release_tag: 'v9.0.0' }),
  )
  await service.discover()
  expect((await service.run({ action: 'status' })).discovery).toMatchObject({
    kind: 'cli_incompatible',
    cliVersion: '9.0.0',
  })
  expect(activate).not.toHaveBeenCalled()
})

it('checks the signed channel without consuming a preview, activating or pinning the channel resolve', async () => {
  const { service, respond, calls, snapshot, activate, pointer, active, success, dir } =
    setupStudio()
  writeFileSync(pointer, JSON.stringify(active))
  await service.discover()
  const preview = await service.run({ action: 'resolve', tier: 'full' })
  const check = async (): Promise<EcosupState> => {
    const state = await service.run({ action: 'checkUpdates' })
    expect(state.preview).toEqual(preview.preview)
    expect(state.snapshot).toBe(digest)
    expect(activate).toHaveBeenCalledTimes(1)
    expect(readFileSync(pointer, 'utf8')).toBe(JSON.stringify(active))
    return state
  }
  expect((await check()).updateInfo?.status).toBe('up_to_date')
  const other = 'a'.repeat(64)
  const latest = join(dir, 'data/snapshots', other + '.json')
  writeFileSync(latest, readFileSync(snapshot))
  respond(success, 'echo ' + quote({ ...previewEvent, snapshot_digest: other }), other)
  expect((await check()).updateInfo).toMatchObject({
    status: 'error',
    detail: expect.stringContaining('consistency'),
  })
  writeFileSync(
    latest,
    JSON.stringify({ kind: 'snapshot', payload: { release_tag: 'v9.0.0' } }),
  )
  expect((await check()).updateInfo).toMatchObject({
    status: 'incompatible_available',
    latestVersion: '9.0.0',
    latestSnapshotDigest: other,
  })
  respond(success, 'echo ' + quote({ ...previewEvent, snapshot_digest: other }))
  expect((await check()).updateInfo?.status).toBe('error')
  respond(success, 'echo offline >&2; exit 1')
  expect((await check()).updateInfo).toMatchObject({
    status: 'error',
    detail: expect.stringContaining('offline'),
  })
  expect(
    calls()
      .split('\n')
      .filter((call) => call.endsWith('resolve --profile studio --channel alpha')),
  ).toHaveLength(5)
  expect(calls()).not.toContain('install')
})

it('rejects stale preview IDs, mismatched inheritance and cache disk failures', async () => {
  const { service, respond, success, calls } = setupStudio()
  const preview = await service.run({ action: 'resolve', preservePdk: true })
  expect(calls()).not.toContain('--pdk-profile')
  await expect(
    service.run({ action: 'install', preservePdk: true, planId: 'stale' }),
  ).rejects.toThrow('Preview')
  await expect(
    service.run({ action: 'install', planId: preview.preview?.planId }),
  ).rejects.toThrow('Preview')
  respond(success, 'echo ' + quote({ ...previewEvent, disk_ok: false }))
  await expect(service.run({ action: 'resolve' })).rejects.toThrow('Insufficient disk')
  expect((await service.run({ action: 'status' })).preview).toBeUndefined()
  expect(calls()).not.toContain('install')
})

it('validates task identifiers, origin and preservation flags at the main boundary', () => {
  for (const request of [
    { action: 'cancel', taskId: 12 },
    { action: 'add', tier: 'extra', origin: 'unsafe' },
    { action: 'resolve', preservePdk: 1 },
    { action: 'install', planId: {} },
  ])
    expect(() => validateRequest(request)).toThrow('Invalid ecosup request')
})

it('rechecks runtime activity after guided resolve and keeps the verified preview', async () => {
  const { service, calls } = setupStudio(
    vi.fn().mockReturnValueOnce(false).mockReturnValue(true),
  )
  await expect(service.run({ action: 'install', withAgent: true })).rejects.toThrow(
    'in use',
  )
  expect(calls()).not.toContain('install')
  expect((await service.run({ action: 'status' })).preview?.selection.withAgent).toBe(
    true,
  )
})

it('validates and forwards structured error details while accepting older engines', async () => {
  const error = {
    protocol_version: 1,
    event: 'error',
    message: 'bad',
    code: 'SHA_MISMATCH',
    previous_active_preserved: false,
    recoverable: true,
  }
  expect(parseEvent(JSON.stringify(error))).toEqual(error)
  for (const state of ['preserved', 'restored', 'replaced', 'absent', 'unknown']) {
    const event = { ...error, previous_active_state: state, taxonomy_code: 'integrity' }
    const { client } = fake('echo ' + quote(event))
    await expect(client.run(['install'], vi.fn())).rejects.toMatchObject({
      previousActiveState: state,
      taxonomyCode: 'integrity',
      previousActivePreserved: false,
    })
  }
  for (const bad of [
    { previous_active_state: 'invalid' },
    { taxonomy_code: 1 },
    { previous_active_preserved: 'yes' },
  ])
    expect(() => parseEvent(JSON.stringify({ ...error, ...bad }))).toThrow(
      'Invalid ecosup',
    )
})

it.each(['darwin', 'win32'] as const)(
  'reports %s as unavailable before startup discovery',
  async (platform) => {
    const { dir, file } = fake('exit 1')
    const service = new PdkTierService({
      env: { ECOS_HOME: dir, ECOSUP_BIN: file },
      platform,
      mirror: async () => 'auto',
      emit: vi.fn(),
      busy: () => false,
      activate: vi.fn(),
    })
    expect(await service.run({ action: 'status' })).toMatchObject({
      platform,
      available: false,
      mode: 'unavailable',
    })
  },
)

function networkFailure(state = 'unknown') {
  return (
    'echo ' +
    quote({
      protocol_version: 1,
      event: 'error',
      code: 'NETWORK',
      message: 'offline',
      recoverable: true,
      previous_active_state: state,
      previous_active_preserved: false,
    })
  )
}

it.each(['resolve', 'doctor', 'checkUpdates'])(
  'reports offline %s as a read-only failure',
  async (action) => {
    const { service, file } = setupStudio()
    writeFileSync(
      file,
      '#!/bin/sh\n' + networkFailure(action === 'doctor' ? 'replaced' : 'unknown'),
    )
    if (action === 'checkUpdates') await service.run({ action })
    else await expect(service.run({ action })).rejects.toThrow('offline')
    expect((await service.run({ action: 'status' })).lastResult).toMatchObject({
      operation: action,
      outcome: 'failed',
      message: expect.stringContaining('offline'),
    })
  },
)

it.each(['preserved', 'restored', 'unknown', 'absent', 'replaced'])(
  'checks the unchanged Studio pointer after an install error reporting %s',
  async (state) => {
    const { service, respond, active, pointer } = setupStudio()
    writeFileSync(pointer, JSON.stringify(active))
    respond(networkFailure(state))
    await service.run({ action: 'resolve' })
    await expect(service.run({ action: 'install' })).rejects.toThrow('offline')
    expect((await service.run({ action: 'status' })).lastResult).toMatchObject({
      outcome: state === 'replaced' ? 'needs_recovery' : 'failed',
      previousActivePreserved: true,
      previousActiveState: state,
    })
  },
)

it.each(['changed', 'unreadable'])(
  'requires recovery if install leaves a %s pointer despite a preservation claim',
  async (kind) => {
    const { service, respond, active } = setupStudio()
    const value = kind === 'changed' ? quote(active) : 'invalid'
    respond(`echo ${value} > "$ECOS_HOME/state/active/studio.json"
${networkFailure('preserved')}`)
    await service.run({ action: 'resolve' })
    await expect(service.run({ action: 'install' })).rejects.toThrow('offline')
    expect((await service.run({ action: 'status' })).lastResult).toMatchObject({
      outcome: 'needs_recovery',
      previousActivePreserved: false,
    })
  },
)

it.each(['response', 'pointer'])(
  'pins the %s binding across an external pointer swap for launch and pdk add',
  async (source) => {
    const { service, respond, calls, active, pointer, activate } = setupStudio()
    const binding = 'b'.repeat(64)
    const foreign = { ...active, binding: 'f'.repeat(64) }
    writeFileSync(
      pointer,
      JSON.stringify(source === 'pointer' ? { ...active, binding } : foreign),
    )
    respond(
      networkFailure(),
      undefined,
      digest,
      source === 'response' ? { ...active, binding } : active,
    )
    await service.discover()
    writeFileSync(pointer, JSON.stringify(foreign))
    expect(activate.mock.calls[0][0].bindingId).toBe(binding)
    expect(service.launch('/ecc').args?.slice(0, 5)).toEqual([
      'exec',
      '--binding',
      binding,
      '--',
      '/usr/bin/env',
    ])
    await expect(service.run({ action: 'add', tier: 'extra' })).rejects.toThrow('offline')
    expect(calls()).toContain(
      'pdk add extra --profile studio --expected-binding ' + binding,
    )
    expect((await service.run({ action: 'status' })).lastResult).toMatchObject({
      outcome: 'failed',
      previousActivePreserved: true,
      previousActiveState: 'unknown',
    })
  },
)

it('refuses malformed binding identifiers before verifying a managed profile', async () => {
  const { service, dir } = setupStudio()
  await expect(
    managedBinding(service.client!, dir, {
      protocol_version: 1,
      event: 'complete',
      ok: true,
      binding: '../foreign',
    }),
  ).rejects.toThrow('Invalid Studio binding')
})

it('reuses a shared CLI PDK and its optional suites offline', async () => {
  const { service, dir, respond, calls, active } = setupStudio()
  const pdk = {
    ownership: 'shared-readonly',
    pdk_root: join(dir, 'shared pdk'),
    pdk_profile: 'ics55-9t-full',
  }
  mkdirSync(pdk.pdk_root)
  const cli = {
    ...complete,
    ...pdk,
    profile: 'cli-stable',
    snapshot_digest: digest,
    trees: { 'ecos-agent': 'a'.repeat(64), 'riscv-toolchain': 'b'.repeat(64) },
  }
  writeFileSync(
    join(dir, 'state/active/cli.json'),
    JSON.stringify({ profile: cli.profile, snapshot_digest: digest }),
  )
  respond('echo ' + quote({ ...active, ...pdk, ecc_only: false }), undefined, digest, cli)
  await service.discover()
  expect((await service.run({ action: 'status' })).tier).toBe('full')
  const args = `--profile studio --channel alpha --version v${version} --shared-pdk ${pdk.pdk_root} --with-agent --with-cpu-sim`
  expect(calls()).toContain('--offline resolve ' + args)
  expect(calls()).toContain(`--offline install ${args} --expected-snapshot ${digest}`)
  expect(calls()).not.toMatch(/--pdk-profile|--ecc-only/)
})

it.each([
  { withAgent: true },
  { withCpuSim: true, preservePdk: true },
  { withAgent: true, withCpuSim: true, tier: 'full' },
])('upgrades an ECC-only installation without a seed with %o', async (options) => {
  const { service, pointer, active, calls } = setupStudio()
  writeFileSync(pointer, JSON.stringify(active))
  await service.discover()
  expect((await service.run({ action: 'resolve' })).preview?.selection.eccOnly).toBe(true)
  const { preview } = await service.run({ action: 'resolve', ...options })
  const tier = options.tier ?? 'standard'
  expect(preview?.selection).toMatchObject({ tier, eccOnly: false })
  await service.run({ action: 'install', ...options, planId: preview?.planId })
  const install = calls()
    .split('\n')
    .find((line) => line.includes(' install '))
  expect(install).toContain('--pdk-profile ' + tier)
  expect(install).not.toContain('--seed')
})

it('reports an older signed channel release without recommending an upgrade', async () => {
  const { service, snapshot } = setupStudio()
  const release_tag = 'v0.0.1'
  writeFileSync(snapshot, JSON.stringify({ kind: 'snapshot', payload: { release_tag } }))
  const { updateInfo, lastResult } = await service.run({ action: 'checkUpdates' })
  expect(lastResult?.outcome).toBe('succeeded')
  expect(updateInfo).toMatchObject({
    status: 'channel_older',
    latestTag: release_tag,
    detail: expect.stringContaining('v0.0.1, an older release'),
  })
  expect(updateInfo?.detail).not.toContain('Update ECOS Studio')
})

it('compares channel versions with SemVer prerelease precedence', () => {
  const ordered = [
    '0.1.0-1',
    '0.1.0-alpha',
    '0.1.0-alpha.2',
    '0.1.0-alpha.11',
    '0.1.0-alpha.12',
    '0.1.0-alpha.beta',
    '0.1.0-rc.1',
    '0.1.0',
    '0.1.1-alpha',
    '0.2.0-alpha.2',
    '0.2.0-alpha.2.post',
    '0.2.0-alpha.2.post0',
    '0.2.0-alpha.2.post1',
    '0.2.0-alpha.2.post1x',
    '0.2.0-alpha.2.post2',
    '0.2.0-alpha.2.post10',
    '0.2.0-alpha.2.posta',
    '0.2.0-alpha.3',
    '0.2.0',
    '0.10.0',
    '1.0.0',
  ]
  for (const [i, left] of ordered.entries()) {
    expect(compareReleaseVersions(left + '+build.1', left)).toBe(0)
    for (const right of ordered.slice(i + 1)) {
      expect(compareReleaseVersions(left, right)).toBeLessThan(0)
      expect(compareReleaseVersions(right, left)).toBeGreaterThan(0)
    }
  }
  for (const bad of ['1', '1.02.3', '1.2.3-alpha.01', '1.2.3-a..b', '1.2.3+'])
    expect(() => compareReleaseVersions(bad, '1.2.3')).toThrow(
      'Invalid snapshot release tag',
    )
})

it('reports host overrides independently of managed profiles', async () => {
  const service = new PdkTierService({
    platform: 'linux',
    external: true,
    env: { ECC_PDK_ROOT: join(tmpdir(), 'ics55') },
    mirror: async () => 'auto',
    emit: vi.fn(),
    busy: () => false,
    activate: vi.fn(),
  })
  expect(await service.run({ action: 'status' })).toMatchObject({
    mode: 'external',
    hostPdkConfigured: true,
    available: false,
  })
})
