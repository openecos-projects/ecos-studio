import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { electronLogger } from './logger'
import { buildReplayCatalog, replaySettings } from './replayService'

let workspace: string
async function json(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, JSON.stringify(value))
}

beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), 'ecos-replay-'))
  await mkdir(join(workspace, 'home'))
  await writeFile(
    join(workspace, 'home/params.toml'),
    '[params.replay]\nenabled = true\n',
  )
})
afterEach(async () => {
  await rm(workspace, { recursive: true, force: true })
})

async function recording(directory = '05_placement_placeopt'): Promise<string> {
  const root = join(workspace, directory, 'output/geometry/replay')
  await json(join(root, 'manifest.json'), {
    schema: 'ecos.replay.v1',
    status: 'complete',
    attempt_id: 'a',
    manifest: 'attempts/a/manifest.json',
  })
  await json(join(root, 'attempts/a/manifest.json'), {
    schema: 'ecos.replay.v1',
    status: 'complete',
    attempt_id: 'a',
    duration_ns: 4500000000,
    frames: [
      { subflow: 'load data', elapsed_ns: 0 },
      { subflow: 'run placement', elapsed_ns: 1000000000 },
    ],
  })
  return root
}

describe('Replay workspace boundary', () => {
  it('reads the CLI-owned flag and defaults missing settings on to match ECC', async () => {
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
    await writeFile(
      join(workspace, 'home/params.toml'),
      '[params.replay]\nenabled = false\n',
    )
    expect(await replaySettings(workspace)).toEqual({ enabled: false })
    await writeFile(join(workspace, 'home/params.toml'), '[params]\n')
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
    await writeFile(join(workspace, 'home/params.toml'), '[params.replay]\n')
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
    await rm(join(workspace, 'home/params.toml'))
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
  })

  it.each([false, true])(
    'honors ECC’s effective Replay projection (%s)',
    async (enabled) => {
      await json(join(workspace, 'home/flow.json'), { options: { replay: { enabled } } })
      if (enabled) await rm(join(workspace, 'home/params.toml'))
      expect(await replaySettings(workspace)).toEqual({ enabled })
    },
  )

  it.each([
    ['eager', true],
    ['lazy', true],
    ['off', false],
  ] as const)(
    'gates projected and persisted Replay on geometry.mode=%s',
    async (mode, enabled) => {
      await json(join(workspace, 'home/flow.json'), {
        options: { replay: { enabled: true }, geometry: { mode, snapshot: !enabled } },
      })
      expect(await replaySettings(workspace)).toEqual({ enabled })
      await rm(join(workspace, 'home/flow.json'))
      await writeFile(
        join(workspace, 'home/params.toml'),
        `[params.replay]\nenabled = true\n[params.geometry]\nmode = "${mode}"\n`,
      )
      expect(await replaySettings(workspace)).toEqual({ enabled })
    },
  )

  it.each(['unknown', false, null])(
    'rejects invalid projected geometry.mode=%j even with a snapshot',
    async (mode) => {
      await json(join(workspace, 'home/flow.json'), {
        options: { replay: { enabled: true }, geometry: { mode, snapshot: true } },
      })
      await expect(replaySettings(workspace)).rejects.toThrow('Invalid geometry.mode')
    },
  )

  it.each(['off', false, { snapshot: 'false' }])(
    'rejects a malformed geometry projection: %j',
    async (geometry) => {
      await json(join(workspace, 'home/flow.json'), {
        options: { replay: { enabled: true }, geometry },
      })
      await expect(replaySettings(workspace)).rejects.toThrow('Invalid geometry')
    },
  )

  it('rejects invalid geometry.mode in params.toml', async () => {
    await writeFile(
      join(workspace, 'home/params.toml'),
      '[params.replay]\nenabled = true\n[params.geometry]\nmode = "headless"\n',
    )
    await expect(replaySettings(workspace)).rejects.toThrow('Invalid geometry.mode')
  })

  it.each([false, true])(
    'gates projected Replay on legacy geometry.snapshot=%s',
    async (snapshot) => {
      await json(join(workspace, 'home/flow.json'), {
        options: { replay: { enabled: true }, geometry: { snapshot } },
      })
      expect(await replaySettings(workspace)).toEqual({ enabled: snapshot })
    },
  )

  it.each([false, true])(
    'gates legacy Replay on geometry.snapshot=%s',
    async (snapshot) => {
      await json(join(workspace, 'home/flow.json'), { options: {} })
      await writeFile(
        join(workspace, 'home/params.toml'),
        `[params.replay]\nenabled = true\n[params.geometry]\nsnapshot = ${snapshot}\n`,
      )
      expect(await replaySettings(workspace)).toEqual({ enabled: snapshot })
    },
  )

  it('defaults legacy workspaces without Replay settings on when snapshots are enabled', async () => {
    await json(join(workspace, 'home/flow.json'), { options: {} })
    await writeFile(
      join(workspace, 'home/params.toml'),
      '[params.geometry]\nsnapshot = true\n',
    )
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
  })

  it('validates legacy snapshot settings when the projection is not boolean', async () => {
    await json(join(workspace, 'home/flow.json'), {
      options: { replay: { enabled: 'true' } },
    })
    await writeFile(
      join(workspace, 'home/params.toml'),
      '[params.replay]\nenabled = true\n[params.geometry]\nsnapshot = "false"\n',
    )
    await expect(replaySettings(workspace)).rejects.toThrow('Invalid geometry.snapshot')
  })

  it('defaults to enabled before home exists to match ECC', async () => {
    await rm(join(workspace, 'home'), { recursive: true })
    expect(await replaySettings(workspace)).toEqual({ enabled: true })
  })

  it.each([
    '[params]\nreplay = 1979-05-27\n',
    '[params]\nreplay = 07:32:00\n',
    '[params]\nreplay = true\n',
    '[params.replay]\nenabled = "true"\n',
  ])('rejects malformed TOML replay settings (%s)', async (content) => {
    await writeFile(join(workspace, 'home/params.toml'), content)
    await expect(replaySettings(workspace)).rejects.toThrow(/Invalid Replay/)
  })

  it('builds a replay catalog when params.toml omits [params.replay]', async () => {
    await writeFile(
      join(workspace, 'home/params.toml'),
      '[params.design]\nname = "gcd"\n',
    )
    await recording()
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Success',
        },
      ],
    })
    const catalog = JSON.parse(
      await readFile(await buildReplayCatalog(workspace), 'utf8'),
    )
    expect(catalog.steps).toHaveLength(1)
    expect(catalog.steps[0]).toMatchObject({ name: 'placement' })
  })

  it.each(['{', 'null', '[]', 'directory'])(
    'retains a replay alongside optional metrics containing %s',
    async (contents) => {
      await recording('..place')
      await json(join(workspace, 'home/flow.json'), {
        steps: [
          { name: 'place', tool: 'dreamplace', directory: '..place', state: 'Success' },
          { name: 'harden', tool: 'ecc', state: 'Success' },
        ],
      })
      const analysis = join(workspace, 'harden_ecc/analysis')
      await mkdir(analysis, { recursive: true })
      const metrics = join(analysis, 'qor_metrics.json')
      if (contents === 'directory') await mkdir(metrics)
      else await writeFile(metrics, contents)
      const warn = vi.spyOn(electronLogger, 'warn').mockImplementation(() => {})
      try {
        const catalog = JSON.parse(
          await readFile(await buildReplayCatalog(workspace), 'utf8'),
        )
        expect(catalog.steps[1]).toMatchObject({ name: 'harden', metrics: [] })
        expect(warn).toHaveBeenCalledOnce()
      } finally {
        warn.mockRestore()
      }
    },
  )

  it('rejects oversized settings and flow documents before parsing', async () => {
    const flow = join(workspace, 'home/flow.json')
    const params = join(workspace, 'home/params.toml')
    await json(flow, { steps: [] })
    await truncate(flow, 16 * 1024 * 1024 + 1)
    await expect(buildReplayCatalog(workspace)).rejects.toThrow('Replay document exceeds')
    await rm(flow)
    await truncate(params, 16 * 1024 * 1024 + 1)
    await expect(replaySettings(workspace)).rejects.toThrow('Replay document exceeds')
  })

  it('rejects optional metrics whose real path escapes the workspace', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ecos-replay-outside-'))
    try {
      const metrics = join(outside, 'qor_metrics.json')
      await json(metrics, { metrics: [] })
      await recording()
      await json(join(workspace, 'home/flow.json'), {
        steps: [
          {
            name: 'placement',
            tool: 'placeopt',
            directory: '05_placement_placeopt',
            state: 'Success',
          },
          { name: 'harden', tool: 'ecc', state: 'Success' },
        ],
      })
      const analysis = join(workspace, 'harden_ecc/analysis')
      await mkdir(analysis, { recursive: true })
      await symlink(metrics, join(analysis, 'qor_metrics.json'))
      await expect(buildReplayCatalog(workspace)).rejects.toThrow(
        'Replay path escapes Workspace',
      )
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })

  it('cleans up its temporary catalog after a failed publish', async () => {
    await recording()
    const home = join(workspace, 'home')
    await json(join(home, 'flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Success',
        },
      ],
    })
    await mkdir(join(home, 'replay-view.json'))

    await expect(buildReplayCatalog(workspace)).rejects.toThrow(/rename/)
    expect((await readdir(home)).sort()).toEqual([
      'flow.json',
      'params.toml',
      'replay-view.json',
    ])
  })

  it.each(['truncated', 'invalid timeline'])(
    'isolates a step with a %s manifest',
    async (failure) => {
      const bad = { name: 'route', tool: 'ecc', state: 'Success', runtime: '00:00:08' }
      const good = {
        name: 'placement',
        tool: 'placeopt',
        directory: '05_placement_placeopt',
        state: 'Success',
      }
      const flow = join(workspace, 'home/flow.json')
      await json(flow, { steps: [bad, good] })
      await recording()
      const path = join(await recording('route_ecc'), 'attempts/a/manifest.json')
      if (failure === 'truncated') await writeFile(path, '{')
      else {
        const data = JSON.parse(await readFile(path, 'utf8'))
        data.frames.push({})
        data.result_metrics = ['partial']
        await json(path, data)
      }
      const catalog = JSON.parse(
        await readFile(await buildReplayCatalog(workspace), 'utf8'),
      )
      expect(catalog.steps[0]).toEqual({
        name: 'route',
        seconds: 8,
        reason: expect.stringContaining('Invalid Replay capture'),
        nodes: [],
        metrics: [],
      })
      expect(catalog.steps[1]).toMatchObject({
        name: 'placement',
        manifest: expect.any(String),
        seconds: 4.5,
      })
      await json(flow, { steps: [bad] })
      await expect(buildReplayCatalog(workspace)).rejects.toThrow('No Replay data')
    },
  )

  it('preserves intervening steps and uses captured timing without rewriting the flow', async () => {
    const flow = {
      steps: [
        { name: 'lec@cts', tool: 'kepler_formal', state: 'Success', runtime: '00:00:02' },
        {
          name: 'preplace',
          tool: 'sizer',
          state: 'Success',
          runtime: '00:00:03',
          resource_observation: { elapsed_seconds: 3.25 },
        },
        {
          name: 'place',
          tool: 'dreamplace',
          directory: '07_place_dreamplace',
          state: 'Success',
          runtime: '00:00:04',
        },
      ],
    }
    const path = join(workspace, 'home/flow.json')
    await json(path, flow)
    await recording('07_place_dreamplace')
    const catalog = JSON.parse(
      await readFile(await buildReplayCatalog(workspace), 'utf8'),
    )
    expect(
      catalog.steps.map((step: { name: string; seconds: number }) => [
        step.name,
        step.seconds,
      ]),
    ).toEqual([
      ['lec@cts', 2],
      ['preplace', 3.25],
      ['place', 4.5],
    ])
    expect(catalog.steps[2].nodes).toEqual([
      { seconds: 0, label: 'load data' },
      { seconds: 1, label: 'run placement' },
    ])
    expect(JSON.parse(await readFile(path, 'utf8'))).toEqual(flow)
  })

  it('uses real runner subflow boundaries including analysis without geometry', async () => {
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Success',
        },
      ],
    })
    const root = await recording()
    const path = join(root, 'attempts/a/manifest.json')
    const manifest = JSON.parse(await readFile(path, 'utf8'))
    manifest.subflow_timing = [
      { name: 'run placement', start_ns: 0, end_ns: 3000000000 },
      { name: 'analysis', start_ns: 3000000000, end_ns: 4000000000 },
    ]
    await json(path, manifest)
    const catalog = JSON.parse(
      await readFile(await buildReplayCatalog(workspace), 'utf8'),
    )
    expect(catalog.steps[0].nodes).toEqual([
      { seconds: 3, label: 'run placement · 3.000s' },
      { seconds: 4, label: 'analysis · 1.000s' },
    ])
  })

  it('does not expose stale attempts or an executing flow', async () => {
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Ongoing',
        },
      ],
    })
    await expect(buildReplayCatalog(workspace)).rejects.toThrow('after the flow stops')
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Success',
        },
      ],
    })
    const root = await recording()
    await json(join(root, 'manifest.json'), { schema: 'ecos.replay.v1', status: 'stale' })
    await expect(buildReplayCatalog(workspace)).rejects.toThrow('No Replay data')
  })

  it('rejects capture paths escaping through symlinks', async () => {
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        {
          name: 'placement',
          tool: 'placeopt',
          directory: '05_placement_placeopt',
          state: 'Success',
        },
      ],
    })
    const root = await recording()
    const manifest = join(root, 'attempts/a/manifest.json')
    await rm(manifest)
    await symlink(join(workspace, 'home/flow.json'), manifest)
    await expect(buildReplayCatalog(workspace)).rejects.toThrow('escapes')
  })

  it('rejects a recorded step directory outside the workspace', async () => {
    await json(join(workspace, 'home/flow.json'), {
      steps: [
        { name: 'place', tool: 'dreamplace', directory: '../place', state: 'Success' },
      ],
    })
    await expect(buildReplayCatalog(workspace)).rejects.toThrow(
      'Invalid flow step directory',
    )
  })
})

it('opens a current failed-check diagnostic without changing the failed flow state', async () => {
  const root = await recording()
  const pointerPath = join(root, 'manifest.json')
  const manifestPath = join(root, 'attempts/a/manifest.json')
  const pointer = JSON.parse(await readFile(pointerPath, 'utf8'))
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'))
  pointer.status = manifest.status = 'diagnostic_only'
  manifest.diagnostic_only = true
  manifest.flow_state = 'Incomplete'
  await json(pointerPath, pointer)
  await json(manifestPath, manifest)
  const flow = {
    steps: [
      {
        name: 'placement',
        tool: 'placeopt',
        directory: '05_placement_placeopt',
        state: 'Incomplete',
      },
    ],
  }
  await json(join(workspace, 'home/flow.json'), flow)
  const catalog = JSON.parse(await readFile(await buildReplayCatalog(workspace), 'utf8'))
  expect(catalog.steps[0].manifest).toBe(manifestPath)
  expect(JSON.parse(await readFile(join(workspace, 'home/flow.json'), 'utf8'))).toEqual(
    flow,
  )
  manifest.diagnostic_only = false
  await json(manifestPath, manifest)
  await expect(buildReplayCatalog(workspace)).rejects.toThrow('Replay attempt mismatch')
})

it.skipIf(!process.env.ECOS_REPLAY_TEST_WORKSPACE)(
  'builds a catalog from the supplied completed tool workspace',
  async () => {
    const path = await buildReplayCatalog(process.env.ECOS_REPLAY_TEST_WORKSPACE!)
    const catalog = JSON.parse(await readFile(path, 'utf8'))
    expect(catalog.steps.some((step: { manifest?: string }) => step.manifest)).toBe(true)
  },
)

it('accepts v2 only when the pointer and attempt schemas agree', async () => {
  const root = await recording()
  await json(join(workspace, 'home/flow.json'), {
    steps: [
      {
        name: 'placement',
        tool: 'placeopt',
        directory: '05_placement_placeopt',
        state: 'Success',
      },
    ],
  })
  for (const name of ['manifest.json', 'attempts/a/manifest.json']) {
    const path = join(root, name)
    const data = JSON.parse(await readFile(path, 'utf8'))
    data.schema = 'ecos.replay.v2'
    await json(path, data)
  }
  await expect(buildReplayCatalog(workspace)).resolves.toBe(
    join(workspace, 'home/replay-view.json'),
  )
})

it('reconciles digest-matching step state.json before accepting Replay captures', async () => {
  await recording('06_cts_placeopt')
  const flowRaw =
    '{"schema_version":3,"step_results_digest":"sha256:9284f696243aeea5195d2f18f3ef1ed1dad3917a67088d7ecf2caff8a9ae3d57","steps":[{"name":"cts","tool":"placeopt","directory":"06_cts_placeopt","state":"Success","peak memory (mb)":128.0,"info":{"execution":{"run_id":"r2"},"other":"ignored"}}]}'
  await writeFile(join(workspace, 'home/flow.json'), flowRaw)
  await json(join(workspace, '06_cts_placeopt/state.json'), {
    schema_version: 1,
    step: 'cts',
    tool: 'placeopt',
    state: 'Incomplete',
  })
  await expect(buildReplayCatalog(workspace)).rejects.toThrow('Replay attempt mismatch')
})
