import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WorkspaceResourceFile } from '@ecos-studio/shared'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { writeClockTree } from '../../e2e/support/clockTreeFixture'
import { WorkspaceResourceService } from './workspaceResourceService'

const tempDirectories: string[] = []
type ProjectScopeProviderDouble = ConstructorParameters<
  typeof WorkspaceResourceService
>[0]['projectScopeProvider']

function isWorkspaceResourceFile(value: unknown): value is WorkspaceResourceFile {
  return (
    typeof value === 'object' &&
    value !== null &&
    'path' in value &&
    typeof value.path === 'string' &&
    'exists' in value &&
    typeof value.exists === 'boolean'
  )
}

async function tempWorkspace(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'ecos-resource-resolver-'))
  tempDirectories.push(directory)
  return directory
}

function provider(root: string): ProjectScopeProviderDouble {
  return {
    getProjectRoot: vi.fn().mockResolvedValue(root),
    requestProjectPathAccess: vi.fn(async (path: string) => path),
  }
}

async function writeJson(path: string, data: unknown): Promise<void> {
  await writeFile(path, JSON.stringify(data, null, 2), 'utf8')
}

async function writeWorkspace(
  root: string,
  steps: Array<{
    name: string
    tool: string
    state?: string
    runtime?: string
    info?: Record<string, unknown>
  }>,
): Promise<void> {
  await mkdir(join(root, 'home'), { recursive: true })
  await writeJson(join(root, 'home', 'parameters.json'), {
    Design: 'gcd',
    'Top module': 'gcd',
    PDK: 'ics55',
  })
  await writeJson(join(root, 'home', 'flow.json'), {
    steps: steps.map((step) => ({
      name: step.name,
      tool: step.tool,
      state: step.state ?? 'Success',
      runtime: step.runtime ?? '',
      info: step.info ?? {},
    })),
  })
}

describe('WorkspaceResourceService', () => {
  it('builds for the captured root and reuses its index for step info', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'route', tool: 'ecc' }])
    const scope = provider(root)
    const service = new WorkspaceResourceService({ projectScopeProvider: scope })
    expect((await service.getIndex()).root).toBe(root)
    expect(scope.getProjectRoot).toHaveBeenCalledOnce()
    vi.mocked(scope.requestProjectPathAccess).mockClear()
    await service.resolveStepInfo({ step: 'route', id: 'layout' })
    expect(scope.requestProjectPathAccess).not.toHaveBeenCalledWith(
      join(root, 'home', 'flow.json'),
    )
  })

  it.each([
    ['post_floorplan', 'ecc', '04_post_floorplan_ecc'],
    ['placement', 'placeopt', '05_placement_placeopt'],
    ['cts', 'placeopt', '06_cts_placeopt'],
    ['routing', 'placeopt', '07_routing_placeopt'],
    ['filler', 'ecc', '08_filler_ecc'],
  ])(
    'discovers indexed %s geometry and its native snapshot manifest',
    async (name, tool, directory) => {
      const root = await tempWorkspace()
      await writeWorkspace(root, [])
      await writeJson(join(root, 'home/flow.json'), {
        schema_version: 3,
        steps: [{ name, tool, directory, state: 'Success' }],
      })
      const geometry = join(root, directory, 'output/geometry')
      await mkdir(geometry, { recursive: true })
      const manifest = join(geometry, 'geometry.manifest')
      await writeFile(manifest, 'schema_version=2\n')
      if (['post_floorplan', 'cts', 'filler'].includes(name))
        await writeClockTree(geometry)
      const service = new WorkspaceResourceService({
        projectScopeProvider: provider(root),
      })
      await expect(
        service.resolveStepInfo({ step: name, id: 'layout' }),
      ).resolves.toMatchObject({
        response: 'available',
        info: {
          geometryManifest: manifest,
          def: join(root, directory, 'output', 'gcd_' + name + '.def.gz'),
        },
      })
      // Numbered / tool-suffixed directory IDs from Physical Analysis also resolve cleanly.
      await expect(
        service.resolveStepInfo({ step: directory, id: 'layout' }),
      ).resolves.toMatchObject({
        response: 'available',
        step: name,
        info: {
          geometryManifest: manifest,
          def: join(root, directory, 'output', 'gcd_' + name + '.def.gz'),
        },
      })
      expect(await service.latestLayoutStepForWorkspace(root)).toBe(name)
    },
  )

  it('prefers exact ledger step and directory matches over normalized aliases and rejects unknown selectors', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [])
    await writeJson(join(root, 'home/flow.json'), {
      schema_version: 3,
      steps: [
        { name: 'route', tool: 'ecc', directory: '07_route_ecc', state: 'Success' },
        {
          name: 'routing',
          tool: 'placeopt',
          directory: '07_routing_placeopt',
          state: 'Success',
        },
      ],
    })
    for (const dir of ['07_route_ecc', '07_routing_placeopt']) {
      const geometry = join(root, dir, 'output/geometry')
      await mkdir(geometry, { recursive: true })
      await writeFile(join(geometry, 'geometry.manifest'), 'schema_version=2\n')
    }
    const service = new WorkspaceResourceService({
      projectScopeProvider: provider(root),
    })
    await expect(
      service.resolveStepInfo({ step: '07_routing_placeopt', id: 'layout' }),
    ).resolves.toMatchObject({
      response: 'available',
      step: 'routing',
      info: {
        geometryManifest: join(
          root,
          '07_routing_placeopt',
          'output/geometry/geometry.manifest',
        ),
      },
    })
    await expect(
      service.resolveStepInfo({ step: 'routing_magic', id: 'layout' }),
    ).resolves.toMatchObject({
      response: 'missing',
    })
  })
  it('uses the latest available candidate geometry without changing the active scope', async () => {
    const root = await tempWorkspace()
    const active = provider(await tempWorkspace())
    const service = new WorkspaceResourceService({ projectScopeProvider: active })
    await writeWorkspace(
      root,
      ['floorplan', 'route', 'harden'].map((name) => ({ name, tool: 'ecc' })),
    )
    await expect(service.latestLayoutStepForWorkspace(root)).rejects.toThrow(/版图/)
    for (const step of ['floorplan', 'route']) {
      const geometry = join(root, step + '_ecc/output/geometry')
      await mkdir(geometry, { recursive: true })
      await writeFile(join(geometry, 'geometry.manifest'), 'schema_version=1')
    }
    expect(await service.latestLayoutStepForWorkspace(root)).toBe('route')
    expect(active.getProjectRoot).not.toHaveBeenCalled()
  })
  it('resolves terminal refresh inputs from the captured workspace after the window root changes', async () => {
    const workspaceA = await tempWorkspace()
    const workspaceB = await tempWorkspace()
    const projectScopeProvider = provider(workspaceB)
    const service = new WorkspaceResourceService({ projectScopeProvider })
    const request = { step: 'route', id: 'layout' } as const
    for (const root of [workspaceA, workspaceB]) {
      await writeWorkspace(root, [{ name: 'route', tool: 'ecc' }])
      const geometry = join(root, 'route_ecc/output/geometry')
      await mkdir(geometry, { recursive: true })
      await writeFile(join(geometry, 'geometry.manifest'), 'schema_version=1')
    }
    await expect(
      service.resolveStepInfoForWorkspace(request, workspaceA),
    ).resolves.toMatchObject({
      response: 'available',
      info: {
        geometryManifest: join(workspaceA, 'route_ecc/output/geometry/geometry.manifest'),
      },
    })
    expect(projectScopeProvider.getProjectRoot).not.toHaveBeenCalled()
    await expect(service.resolveStepInfo(request)).resolves.toMatchObject({
      response: 'available',
      info: {
        geometryManifest: join(workspaceB, 'route_ecc/output/geometry/geometry.manifest'),
      },
    })
  })

  it('only exposes the Antenna report in the Antenna Check layout info', async () => {
    const root = await tempWorkspace()
    const steps = ['floorplan', 'routing', 'sta', 'antennaCheck']
    await writeWorkspace(
      root,
      steps.map((name) => ({ name, tool: 'ecc' })),
    )
    for (const step of steps) {
      const geometry = join(root, `${step}_ecc`, 'output', 'geometry')
      await mkdir(geometry, { recursive: true })
      await writeFile(join(geometry, 'geometry.manifest'), 'schema_version=1')
    }
    const feature = join(root, 'antennaCheck_ecc', 'feature')
    await mkdir(feature, { recursive: true })
    const report = join(feature, 'antennaCheck.step.json')
    await writeJson(report, {})
    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })

    for (const step of ['floorplan', 'routing', 'sta']) {
      const layout = await service.resolveStepInfo({ step, id: 'layout' })
      expect(layout.response).toBe('available')
      expect(layout.info).not.toHaveProperty('antenna')
    }
    const layout = await service.resolveStepInfo({ step: 'antennaCheck', id: 'layout' })
    expect(layout.response).toBe('available')
    expect(layout.info.antenna).toBe(report)
  })

  it.each(['postRouteLec', 'post_route_lec'])(
    'resolves %s layout from its own output geometry',
    async (name) => {
      const root = await tempWorkspace()
      await writeWorkspace(root, [{ name, tool: 'kepler_formal' }])
      const output = join(root, `${name}_kepler_formal`, 'output')
      await mkdir(join(output, 'geometry'), { recursive: true })
      await writeFile(join(output, `gcd_${name}.def.gz`), 'def')
      await writeFile(join(output, 'geometry', 'geometry.manifest'), 'schema_version=1')
      const service = new WorkspaceResourceService({
        projectScopeProvider: provider(root),
      })
      const layout = await service.resolveStepInfo({ id: 'layout', step: name })
      expect(layout.response).toBe('available')
      expect(layout.info).toMatchObject({
        geometryManifest: join(output, 'geometry', 'geometry.manifest'),
        def: join(output, `gcd_${name}.def.gz`),
      })
    },
  )

  it('resolves harden layout with only a geometry manifest', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'harden', tool: 'ecc' }])
    const output = join(root, 'harden_ecc/output')
    await mkdir(join(output, 'geometry'), { recursive: true })
    const geometryManifest = join(output, 'geometry/geometry.manifest')
    await writeFile(geometryManifest, 'schema_version=1')
    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    await expect(
      service.resolveStepInfo({ id: 'layout', step: 'harden' }),
    ).resolves.toMatchObject({
      response: 'available',
      missing: [],
      info: { geometryManifest, def: join(output, 'gcd_harden.def.gz') },
    })
  })

  afterEach(async () => {
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it('builds an ECC step resource index from parameters and flow files', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await mkdir(join(root, 'place_ecc', 'output'), { recursive: true })
    await mkdir(join(root, 'place_ecc', 'analysis'), { recursive: true })
    await writeJson(join(root, 'home', 'parameters.json'), {
      Design: 'gcd',
      'Top module': 'gcd',
      PDK: 'ics55',
    })
    await writeJson(join(root, 'home', 'flow.json'), {
      steps: [
        { name: 'place', tool: 'ecc', state: 'Success', runtime: '00:00:01', info: {} },
      ],
    })
    await writeFile(join(root, 'place_ecc', 'output', 'gcd_place.json'), '{}', 'utf8')
    await writeFile(join(root, 'place_ecc', 'output', 'gcd_place.png'), 'png', 'utf8')
    await writeFile(join(root, 'place_ecc', 'analysis', 'qor_metrics.json'), '{}', 'utf8')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('available')
    expect(index.design).toBe('gcd')
    expect(index.topModule).toBe('gcd')
    expect(index.pdk).toBe('ics55')
    expect(index.flow.steps).toHaveLength(1)
    expect(index.flow.steps[0].directory).toBe(join(root, 'place_ecc'))
    expect(index.flow.steps[0].resources.output.json).toMatchObject({
      path: join(root, 'place_ecc', 'output', 'gcd_place.json'),
      exists: true,
      kind: 'layout-json',
    })
    expect(index.flow.steps[0].resources.output.image).toMatchObject({
      path: join(root, 'place_ecc', 'output', 'gcd_place.png'),
      exists: true,
      kind: 'layout-image',
    })
  })

  it('accepts ECC geometry manifests without requiring a GDS file', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])
    const outputDirectory = join(root, 'place_ecc', 'output')
    await mkdir(join(outputDirectory, 'geometry'), { recursive: true })
    await writeFile(join(outputDirectory, 'gcd_place.def.gz'), 'def', 'utf8')
    await writeFile(join(outputDirectory, 'gcd_place.v.gz'), 'verilog', 'utf8')
    await writeFile(join(outputDirectory, 'geometry', 'geometry.manifest'), '{}', 'utf8')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()
    const layout = await service.resolveStepInfo({ id: 'layout', step: 'place' })

    expect(layout.response).toBe('available')
    expect(layout.missing).not.toContain(join(outputDirectory, 'gcd_place.gds'))
    expect(index.flow.steps[0].resources.output.verilog).toMatchObject({
      path: join(outputDirectory, 'gcd_place.v.gz'),
      exists: true,
    })
  })

  it('indexes timing JSON and reports in legacy data/sta workspaces', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'sta', tool: 'ecc' }])
    const dir = join(root, 'sta_ecc/data/sta')
    await mkdir(dir, { recursive: true })
    await writeJson(join(dir, 'gcd.rpt.json'), { wns: -0.1 })
    await writeFile(join(dir, 'gcd.rpt'), 'Timing report')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const { resources } = (await service.getIndex()).flow.steps[0]
    expect(resources.feature.timing).toMatchObject({
      path: join(dir, 'gcd.rpt.json'),
      exists: true,
    })
    expect(resources.report.sta).toMatchObject({
      timing: { path: join(dir, 'gcd.rpt'), exists: true },
    })
  })

  it('keeps resolving legacy uncompressed Verilog outputs', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])
    const outputDirectory = join(root, 'place_ecc', 'output')
    await mkdir(outputDirectory, { recursive: true })
    await writeFile(join(outputDirectory, 'gcd_place.v'), 'verilog', 'utf8')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.flow.steps[0].resources.output.verilog).toMatchObject({
      path: join(outputDirectory, 'gcd_place.v'),
      exists: true,
    })
  })

  it('builds the resource index from home/params.toml workspaces', async () => {
    const root = await tempWorkspace()
    const outputDirectory = join(root, 'place_ecc', 'output')
    await mkdir(join(root, 'home'), { recursive: true })
    await mkdir(outputDirectory, { recursive: true })
    await mkdir(join(outputDirectory, 'gcd_place_db'), { recursive: true })
    await writeFile(
      join(root, 'home', 'params.toml'),
      [
        '[design]',
        'name = "gcd"',
        'top = "gcd"',
        '',
        '[pdk]',
        'name = "ics55"',
        'root = "/pdk/ics55"',
        '',
        '[params]',
        'design = "gcd"',
        'top_module = "gcd"',
        'pdk = "ics55"',
        'frequency_max = 100.0',
        '',
      ].join('\n'),
      'utf8',
    )
    await writeJson(join(root, 'home', 'flow.json'), {
      steps: [
        { name: 'place', tool: 'ecc', state: 'Success', runtime: '00:00:01', info: {} },
      ],
    })
    await writeFile(join(outputDirectory, 'gcd_place.def.gz'), 'def', 'utf8')
    await writeFile(join(outputDirectory, 'gcd_place.gds'), 'gds', 'utf8')
    await writeFile(join(outputDirectory, 'gcd_place.png'), 'png', 'utf8')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('available')
    expect(index.design).toBe('gcd')
    expect(index.topModule).toBe('gcd')
    expect(index.pdk).toBe('ics55')
    expect(index.parameters).toMatchObject({
      design: 'gcd',
      top_module: 'gcd',
      pdk: 'ics55',
      frequency_max: 100.0,
    })
    expect(index.home.parametersJson).toMatchObject({
      path: join(root, 'home', 'params.toml'),
      exists: true,
      kind: 'parameters',
    })
    expect(index.flow.steps).toHaveLength(1)
    expect(index.flow.steps[0].directory).toBe(join(root, 'place_ecc'))
    expect(index.flow.steps[0].resources.output.gds).toMatchObject({
      path: join(outputDirectory, 'gcd_place.gds'),
      exists: true,
    })

    const layout = await service.resolveStepInfo({ id: 'layout', step: 'place' })
    expect(layout.response).toBe('available')

    const parameters = await service.readParameters()
    expect(parameters).toMatchObject({ design: 'gcd', top_module: 'gcd', pdk: 'ics55' })
  })

  it('rejects a non-file parameter input during preflight', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home', 'parameters.json'), { recursive: true })
    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    await expect(service.readParameters()).rejects.toThrow('regular file')
  })

  it('marks the index error when home/params.toml is malformed', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await writeFile(join(root, 'home', 'params.toml'), '[design\n', 'utf8')
    await writeJson(join(root, 'home', 'flow.json'), { steps: [] })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('error')
    expect(index.messages.join('\n')).toContain('Failed to parse')
  })

  it('discovers every file below a step report directory', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'sta', tool: 'ecc' }])
    await writeJson(join(root, 'home', 'flow.json'), {
      schema_version: 3,
      steps: [{ name: 'sta', tool: 'ecc', state: 'Success', directory: '18_sta_ecc' }],
    })
    const reportDirectory = join(root, '18_sta_ecc', 'report')
    await mkdir(join(reportDirectory, 'MAX_125', 'Cworst'), { recursive: true })
    await writeFile(join(reportDirectory, 'sta.db.rpt'), 'summary', 'utf8')
    await writeFile(
      join(reportDirectory, 'MAX_125', 'Cworst', 'timing_max.rpt'),
      'timing',
      'utf8',
    )
    await writeFile(
      join(reportDirectory, 'MAX_125', 'Cworst', 'summary.json'),
      '{}',
      'utf8',
    )

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()
    const reports = Object.values(index.flow.steps[0]!.resources.report).flatMap(
      (resource) =>
        isWorkspaceResourceFile(resource)
          ? [resource]
          : Object.values(resource).filter(isWorkspaceResourceFile),
    )

    expect(
      reports.filter((resource) => resource.exists).map((resource) => resource.path),
    ).toEqual(
      expect.arrayContaining([
        join(reportDirectory, 'sta.db.rpt'),
        join(reportDirectory, 'MAX_125', 'Cworst', 'timing_max.rpt'),
        join(reportDirectory, 'MAX_125', 'Cworst', 'summary.json'),
      ]),
    )
  })

  it('uses the sizer workspace directory convention for steps with spaces', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [
      { name: 'Timing optimization', tool: 'sizer', state: 'Incomplete' },
    ])
    await mkdir(join(root, 'timing_optimization_sizer', 'log'), { recursive: true })
    await writeFile(
      join(root, 'timing_optimization_sizer', 'log', 'Timing optimization.log'),
      'sizer log',
      'utf8',
    )

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.flow.steps[0].directory).toBe(join(root, 'timing_optimization_sizer'))
    expect(index.flow.steps[0].resources.log.file).toMatchObject({
      path: join(root, 'timing_optimization_sizer', 'log', 'Timing optimization.log'),
      exists: true,
      kind: 'log',
    })
  })

  it('indexes Sizer output names and geometry manifests', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'Timing optimization', tool: 'sizer' }])
    const outputDirectory = join(root, 'timing_optimization_sizer', 'output')
    await mkdir(join(outputDirectory, 'geometry'), { recursive: true })
    await mkdir(join(outputDirectory, 'gcd_Timing optimization_db'), { recursive: true })
    await writeFile(join(outputDirectory, 'gcd_timing_optimization.def.gz'), 'def')
    await writeFile(join(outputDirectory, 'gcd_timing_optimization.v.gz'), 'verilog')
    await writeFile(
      join(outputDirectory, 'gcd_Timing optimization_db', 'design.idb'),
      'db',
    )
    await writeFile(join(outputDirectory, 'geometry', 'geometry.manifest'), '{}')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()
    const layout = await service.resolveStepInfo({
      id: 'layout',
      step: 'Timing optimization',
    })

    expect(index.flow.steps[0].resources.output.def).toMatchObject({
      path: join(outputDirectory, 'gcd_timing_optimization.def.gz'),
      exists: true,
    })
    expect(index.flow.steps[0].resources.output.verilog).toMatchObject({
      path: join(outputDirectory, 'gcd_timing_optimization.v.gz'),
      exists: true,
    })
    expect(layout.response).toBe('available')
  })

  it('exposes workspace-level view package tech resources from the design view directory', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])
    await mkdir(join(root, 'gcd_view', 'tech'), { recursive: true })
    await writeJson(join(root, 'gcd_view', 'manifest.json'), {
      schema: 'ecc.view.v1',
      format: 'layout_view_package',
      files: {
        meta: 'meta.json',
        layers: 'tech/layers.json',
        sites: 'tech/sites.json',
        vias: 'tech/vias.json',
        cell_masters: 'tech/cell_masters.json',
      },
    })
    await writeJson(join(root, 'gcd_view', 'meta.json'), {})
    await writeJson(join(root, 'gcd_view', 'tech', 'layers.json'), {})
    await writeJson(join(root, 'gcd_view', 'tech', 'sites.json'), {})
    await writeJson(join(root, 'gcd_view', 'tech', 'vias.json'), {})
    await writeJson(join(root, 'gcd_view', 'tech', 'cell_masters.json'), {})

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.tech).toMatchObject({
      packageRoot: join(root, 'gcd_view'),
      source: 'view-package',
      manifest: {
        path: join(root, 'gcd_view', 'manifest.json'),
        exists: true,
        kind: 'tech-json',
      },
      layers: {
        path: join(root, 'gcd_view', 'tech', 'layers.json'),
        exists: true,
        kind: 'tech-json',
      },
      sites: {
        path: join(root, 'gcd_view', 'tech', 'sites.json'),
        exists: true,
        kind: 'tech-json',
      },
      vias: {
        path: join(root, 'gcd_view', 'tech', 'vias.json'),
        exists: true,
        kind: 'tech-json',
      },
      cellMasters: {
        path: join(root, 'gcd_view', 'tech', 'cell_masters.json'),
        exists: true,
        kind: 'tech-json',
      },
    })
  })

  it('discovers tech resources from a step output view package', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'dreamplace' }])
    const packageRoot = join(root, 'place_dreamplace', 'output', 'gcd_place_view')
    await mkdir(join(packageRoot, 'tech'), { recursive: true })
    await writeJson(join(packageRoot, 'manifest.json'), {
      schema: 'ecc.view.v1',
      format: 'layout_view_package',
      files: {
        meta: 'meta.json',
        layers: 'tech/layers.json',
        sites: 'tech/sites.json',
        vias: 'tech/vias.json',
        cell_masters: 'tech/cell_masters.json',
      },
    })
    await writeJson(join(packageRoot, 'meta.json'), {})
    await writeJson(join(packageRoot, 'tech', 'layers.json'), {})
    await writeJson(join(packageRoot, 'tech', 'sites.json'), {})
    await writeJson(join(packageRoot, 'tech', 'vias.json'), {})
    await writeJson(join(packageRoot, 'tech', 'cell_masters.json'), {})

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.tech).toMatchObject({
      packageRoot,
      source: 'view-package',
      manifest: {
        path: join(packageRoot, 'manifest.json'),
        exists: true,
        kind: 'tech-json',
      },
      layers: {
        path: join(packageRoot, 'tech', 'layers.json'),
        exists: true,
        kind: 'tech-json',
      },
      sites: {
        path: join(packageRoot, 'tech', 'sites.json'),
        exists: true,
        kind: 'tech-json',
      },
      vias: {
        path: join(packageRoot, 'tech', 'vias.json'),
        exists: true,
        kind: 'tech-json',
      },
      cellMasters: {
        path: join(packageRoot, 'tech', 'cell_masters.json'),
        exists: true,
        kind: 'tech-json',
      },
    })
  })

  it('keeps the resource index available when a discovered tech package has missing tech files', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])
    await mkdir(join(root, 'gcd_view', 'tech'), { recursive: true })
    await writeJson(join(root, 'gcd_view', 'manifest.json'), {
      schema: 'ecc.view.v1',
      format: 'layout_view_package',
      files: {
        layers: 'tech/layers.json',
        sites: 'tech/sites.json',
        vias: 'tech/vias.json',
        cell_masters: 'tech/cell_masters.json',
      },
    })
    await writeJson(join(root, 'gcd_view', 'tech', 'layers.json'), {})

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('available')
    expect(index.tech?.layers.exists).toBe(true)
    expect(index.tech?.sites).toMatchObject({
      path: join(root, 'gcd_view', 'tech', 'sites.json'),
      exists: false,
      kind: 'tech-json',
    })
    expect(index.tech?.vias.exists).toBe(false)
    expect(index.tech?.cellMasters.exists).toBe(false)
  })

  it('returns resolveStepInfo(layout) with missing native-render inputs instead of throwing', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await writeJson(join(root, 'home', 'parameters.json'), {
      Design: 'gcd',
      'Top module': 'gcd',
      PDK: 'ics55',
    })
    await writeJson(join(root, 'home', 'flow.json'), {
      steps: [{ name: 'route', tool: 'ecc', state: 'Unstart', runtime: '', info: {} }],
    })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'ROUTE', id: 'layout' })

    expect(result).toMatchObject({
      step: 'route',
      id: 'layout',
      response: 'missing',
      info: {
        db: join(root, 'route_ecc', 'output', 'gcd_route_db'),
        def: join(root, 'route_ecc', 'output', 'gcd_route.def.gz'),
        gds: join(root, 'route_ecc', 'output', 'gcd_route.gds'),
        image: join(root, 'route_ecc', 'output', 'gcd_route.png'),
        json: join(root, 'route_ecc', 'output', 'gcd_route.json'),
      },
    })
    expect(result.missing).toEqual(
      expect.arrayContaining([
        join(root, 'route_ecc', 'output', 'gcd_route.png'),
        join(root, 'route_ecc', 'output', 'gcd_route.def.gz'),
        join(root, 'route_ecc', 'output', 'gcd_route.gds'),
        join(root, 'route_ecc', 'output', 'gcd_route_db'),
      ]),
    )
    expect(result.missing).not.toContain(
      join(root, 'route_ecc', 'output', 'gcd_route.json'),
    )
  })

  it('does not require the legacy step view JSON package for layout info', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'dreamplace' }])
    await mkdir(join(root, 'place_dreamplace', 'output', 'gcd_place_db'), {
      recursive: true,
    })
    await writeFile(join(root, 'place_dreamplace', 'output', 'gcd_place.def.gz'), 'def')
    await writeFile(join(root, 'place_dreamplace', 'output', 'gcd_place.gds'), 'gds')
    await writeFile(join(root, 'place_dreamplace', 'output', 'gcd_place.png'), 'png')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'place', id: 'layout' })

    expect(result).toMatchObject({
      step: 'place',
      id: 'layout',
      response: 'available',
      info: {
        db: join(root, 'place_dreamplace', 'output', 'gcd_place_db'),
        def: join(root, 'place_dreamplace', 'output', 'gcd_place.def.gz'),
        gds: join(root, 'place_dreamplace', 'output', 'gcd_place.gds'),
        image: join(root, 'place_dreamplace', 'output', 'gcd_place.png'),
        viewJson: join(root, 'place_dreamplace', 'output', 'gcd_place_view'),
        geometryManifest: join(
          root,
          'place_dreamplace',
          'output',
          'geometry',
          'geometry.manifest',
        ),
      },
    })
    expect(result.missing).toEqual([])
    expect(result.missing).not.toContain(
      join(root, 'place_dreamplace', 'output', 'gcd_place_view'),
    )
  })

  it.each([
    ['Floorplan', 'ecc'],
    ['macro_placement', 'ifp'],
    ['macro_placement', 'placeopt'],
    ['place', 'dreamplace'],
    ['CTS', 'ecc'],
    ['legalization', 'dreamplace'],
    ['route', 'ecc'],
    ['drc', 'ecc'],
    ['lvs', 'ecc'],
    ['filler', 'ecc'],
    ['RCX', 'ecc'],
  ])('marks %s layout available from native renderer inputs', async (stepName, tool) => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: stepName, tool }])
    const stepDirectory = join(root, `${stepName}_${tool}`)
    const outputDirectory = join(stepDirectory, 'output')
    await mkdir(join(outputDirectory, `gcd_${stepName}_db`), { recursive: true })
    await writeFile(join(outputDirectory, `gcd_${stepName}.def.gz`), 'def')
    await writeFile(join(outputDirectory, `gcd_${stepName}.gds`), 'gds')
    await writeFile(join(outputDirectory, `gcd_${stepName}.png`), 'png')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: stepName, id: 'layout' })

    expect(result).toMatchObject({
      step: stepName,
      id: 'layout',
      response: 'available',
      info: {
        db: join(outputDirectory, `gcd_${stepName}_db`),
        def: join(outputDirectory, `gcd_${stepName}.def.gz`),
        gds: join(outputDirectory, `gcd_${stepName}.gds`),
        image: join(outputDirectory, `gcd_${stepName}.png`),
      },
      missing: [],
    })
  })

  it('resolves Harden preview and subflow resources from the ECC step directory', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'Harden', tool: 'ecc' }])
    await mkdir(join(root, 'Harden_ecc', 'output'), { recursive: true })
    await writeFile(join(root, 'Harden_ecc', 'output', 'gcd_Harden.png'), 'png', 'utf8')
    await writeJson(join(root, 'Harden_ecc', 'subflow.json'), {
      path: join(root, 'Harden_ecc', 'subflow.json'),
      steps: [{ name: 'run harden', state: 'Success' }],
    })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })

    await expect(
      service.resolveStepInfo({ step: 'harden', id: 'layout' }),
    ).resolves.toMatchObject({
      step: 'Harden',
      response: 'missing',
      info: {
        image: join(root, 'Harden_ecc', 'output', 'gcd_Harden.png'),
      },
    })
    await expect(
      service.resolveStepInfo({ step: 'Harden', id: 'subflow' }),
    ).resolves.toMatchObject({
      step: 'Harden',
      response: 'available',
      info: {
        path: join(root, 'Harden_ecc', 'subflow.json'),
      },
    })
  })

  it('does not expose configuration for Synthesis even when flow_ecc.json exists', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'Synthesis', tool: 'yosys' }])
    await mkdir(join(root, 'config'), { recursive: true })
    await writeFile(join(root, 'config', 'flow_ecc.json'), '{}', 'utf8')

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'synthesis', id: 'config' })

    expect(result).toMatchObject({
      step: 'Synthesis',
      response: 'available',
      info: {},
      missing: [],
    })
    expect(result.info.path).toBeUndefined()
    expect(result.info.config).toBeUndefined()
  })

  it.each([
    ['Timing optimization', []],
    ['Signoff', []],
    ['lvs', ['drc_default_config.json', 'flow_config.json']],
    ['Harden', ['sta_ecc.json']],
    ['place', ['filler_ecc.json']],
    ['legalization', ['filler_ecc.json']],
  ])(
    'does not expose configuration for ECC %s even when unrelated config files exist',
    async (stepName, extraConfigFiles) => {
      const root = await tempWorkspace()
      await writeWorkspace(root, [{ name: stepName, tool: 'ecc' }])
      await mkdir(join(root, 'config'), { recursive: true })
      await writeFile(join(root, 'config', 'flow_ecc.json'), '{"ConfigPath":{}}', 'utf8')
      await Promise.all(
        extraConfigFiles.map((filename) =>
          writeFile(join(root, 'config', filename), '{}', 'utf8'),
        ),
      )

      const service = new WorkspaceResourceService({
        projectScopeProvider: provider(root),
      })
      const result = await service.resolveStepInfo({
        step: stepName,
        id: 'config',
      })

      expect(result).toMatchObject({
        step: stepName,
        response: 'available',
        missing: [],
      })
      expect(result.info.config).toBeUndefined()
      expect(result.info.path).toBeUndefined()
    },
  )

  it('returns available empty maps info when the density map directory does not exist', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'place', id: 'maps' })

    expect(result).toMatchObject({
      step: 'place',
      id: 'maps',
      response: 'available',
      info: {},
      missing: [],
    })
  })

  it('returns frontend simulation cases with waveform paths from cases.json', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'sim', tool: 'verilator' }])
    await mkdir(join(root, 'sim_verilator', 'log'), { recursive: true })
    await mkdir(join(root, 'sim_verilator', 'report'), { recursive: true })
    await writeFile(join(root, 'sim_verilator', 'log', 'log.txt'), 'sim log', 'utf8')
    await writeFile(
      join(root, 'sim_verilator', 'report', 'sim.rpt'),
      'sim report',
      'utf8',
    )
    await writeFile(join(root, 'sim_verilator', 'subflow.json'), '{}', 'utf8')
    await writeJson(join(root, 'sim_verilator', 'report', 'cases.json'), {
      suite: 'cpu_tests',
      cases: [
        {
          name: 'add.soc',
          ok: true,
          returncode: 0,
          wave: join(root, 'sim_verilator', 'output', 'cases', 'add.soc', 'wave.vcd'),
          log: join(root, 'sim_verilator', 'output', 'cases', 'add.soc', 'log.txt'),
        },
      ],
    })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'sim', id: 'frontend_detail' })

    expect(result).toMatchObject({
      step: 'sim',
      id: 'frontend_detail',
      response: 'available',
      info: {
        step: 'sim',
        cases: [
          {
            name: 'add.soc',
            ok: true,
            wave: join(root, 'sim_verilator', 'output', 'cases', 'add.soc', 'wave.vcd'),
          },
        ],
      },
      missing: [],
    })
  })

  it('loads settings before the first Review and keeps them available on doctor failure', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'review', tool: 'fe', state: 'Unstart' }])
    const reviewDoctor = vi.fn().mockRejectedValue(new Error('Missing CLI'))
    const service = new WorkspaceResourceService({
      projectScopeProvider: provider(root),
      reviewDoctor,
    })
    const request = { step: 'review', id: 'frontend_review_settings' } as const
    expect((await service.resolveStepInfo(request)).response).toBe('error')
    expect(reviewDoctor).not.toHaveBeenCalled()
    await writeJson(join(root, 'home', 'parameters.json'), {
      'Design Tool': 'frontend',
      review_rtl_buddy_cdc: 'false',
    })
    expect(await service.resolveStepInfo(request)).toMatchObject({
      response: 'available',
      info: {
        root,
        readOnly: false,
        settings: { review_rtl_buddy_cdc: false },
        toolError: expect.stringContaining('Missing CLI'),
      },
    })
    expect(reviewDoctor).toHaveBeenCalledWith(root)
  })
  it('reads Review checks only for a finished FE step in the active workspace', async () => {
    const root = await tempWorkspace()
    const readReviewScope = vi
      .fn()
      .mockResolvedValue({ scope: { status: 'tool_limited' } })
    const service = new WorkspaceResourceService({
      projectScopeProvider: provider(root),
      readReviewScope,
    })
    const request = { step: 'review', id: 'frontend_review_scope' } as const
    await writeWorkspace(root, [{ name: 'review', tool: 'fe', state: 'Ongoing' }])
    expect((await service.resolveStepInfo(request)).response).toBe('error')
    await writeWorkspace(root, [
      { name: 'review', tool: 'fe', state: 'Incomplete' },
      { name: 'sim', tool: 'verilator' },
    ])
    expect((await service.resolveStepInfo({ ...request, step: 'sim' })).response).toBe(
      'error',
    )
    expect(readReviewScope).not.toHaveBeenCalled()
    expect(await service.resolveStepInfo(request)).toMatchObject({
      response: 'available',
      info: { scope: { status: 'tool_limited' } },
    })
    expect(readReviewScope).toHaveBeenCalledWith(root)
  })

  it('does not present a suspended downstream report as a current success', async () => {
    const root = await tempWorkspace()
    const info = { stale: true, previous_success_at: '2026-01-01T00:00:00Z' }
    await writeWorkspace(root, [{ name: 'review', tool: 'fe', state: 'Unstart', info }])
    await mkdir(join(root, 'review_fe', 'report'), { recursive: true })
    await writeJson(join(root, 'review_fe', 'report', 'frontend_detail.json'), {
      state: 'Success',
      qor: { metrics: { quality_status: 'pass' } },
    })
    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({
      step: 'review',
      id: 'frontend_detail',
    })
    expect(result).toMatchObject({
      response: 'available',
      info: { state: 'Unstart', info },
    })
    expect(result.info).not.toHaveProperty('qor')
  })

  it('adds local coverage counts and clockless handoff metadata to a completed sim snapshot', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'sim', tool: 'verilator' }])
    const reportDir = join(root, 'sim_verilator', 'report')
    await mkdir(reportDir, { recursive: true })
    await mkdir(join(root, 'handoff'), { recursive: true })
    const design = { clock_port: null, clock_port_source: 'none' }
    const snapshot = {
      artifacts: [],
      logs: [],
      reports: [],
      summary: {},
      cases: [{ name: 'tb', ok: true }],
      qor: {},
    }
    const coverage = {
      status: 'ok',
      by_ownership: { design: { line: { covered: 0, total: 3 } } },
    }
    await Promise.all([
      writeJson(join(reportDir, 'frontend_detail.json'), snapshot),
      writeJson(join(reportDir, 'coverage.json'), {
        ...coverage,
        files: [{ file: 'top.sv' }],
      }),
      writeJson(join(root, 'handoff', 'handoff.json'), { schema_version: 1, design }),
    ])

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const request = { step: 'sim', id: 'frontend_detail' } as const
    const result = await service.resolveStepInfo(request)
    expect(result.info).toEqual({ ...snapshot, coverage, handoff: { design } })

    await writeFile(join(reportDir, 'coverage.json'), '{', 'utf8')
    expect((await service.resolveStepInfo(request)).info).toEqual({
      ...snapshot,
      handoff: { design },
    })
  })

  it('hydrates a completed frontend detail snapshot with local QoR artifacts', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'review', tool: 'fe', state: 'Ongoing' }])
    await mkdir(join(root, 'review_fe', 'analysis'), { recursive: true })
    await mkdir(join(root, 'review_fe', 'report'), { recursive: true })
    const qor = {
      metrics: { generation: 'review-1', metrics: [], schema_version: 3 },
      summary: {
        analysis_status: 'valid',
        gates: [],
        generation: 'review-1',
        quality_status: 'pass',
        schema_version: 4,
      },
      hotspots: { generation: 'review-1', hotspots: [], schema_version: 3 },
    }
    await Promise.all([
      writeJson(join(root, 'review_fe', 'analysis', 'qor_metrics.json'), qor.metrics),
      writeJson(join(root, 'review_fe', 'analysis', 'qor_summary.json'), qor.summary),
      writeJson(join(root, 'review_fe', 'analysis', 'qor_hotspots.json'), qor.hotspots),
    ])
    const snapshot = {
      artifacts: [],
      logs: [],
      reports: [],
      review: {
        path: join(root, 'review_fe', 'report', 'rtl_review.json'),
        summary: { status: 'needs_attention', warnings: 2 },
      },
      state: 'Success',
      step: 'review',
      summary: { status: 'Success' },
      tool: 'fe',
    }
    await writeJson(join(root, 'review_fe', 'report', 'frontend_detail.json'), snapshot)

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({
      step: 'review',
      id: 'frontend_detail',
    })

    expect(result).toMatchObject({
      response: 'available',
      info: { ...snapshot, qor },
    })
  })

  it('preserves QoR embedded in a completed frontend detail snapshot', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'review', tool: 'fe' }])
    await mkdir(join(root, 'review_fe', 'analysis'), { recursive: true })
    await mkdir(join(root, 'review_fe', 'report'), { recursive: true })
    const embeddedQor = {
      metrics: { generation: 'embedded-1', metrics: [], schema_version: 3 },
      summary: {
        analysis_status: 'valid',
        gates: [],
        generation: 'embedded-1',
        quality_status: 'pass',
        schema_version: 4,
      },
      hotspots: { generation: 'embedded-1', hotspots: [], schema_version: 3 },
    }
    const snapshot = {
      artifacts: [],
      logs: [],
      qor: embeddedQor,
      reports: [],
      state: 'Success',
      step: 'review',
      summary: { status: 'Success' },
      tool: 'fe',
    }
    await writeJson(join(root, 'review_fe', 'report', 'frontend_detail.json'), snapshot)
    await writeFile(
      join(root, 'review_fe', 'analysis', 'qor_metrics.json'),
      'invalid JSON',
      'utf8',
    )

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({
      step: 'review',
      id: 'frontend_detail',
    })

    expect(result).toMatchObject({
      response: 'available',
      info: snapshot,
    })
  })

  it('returns density map CSVs in the renderer map gallery shape', async () => {
    const root = await tempWorkspace()
    await writeWorkspace(root, [{ name: 'place', tool: 'ecc' }])
    await mkdir(join(root, 'place_ecc', 'feature', 'density_map'), { recursive: true })
    await writeFile(
      join(root, 'place_ecc', 'feature', 'density_map', 'cell_density.csv'),
      '0,1',
      'utf8',
    )
    await writeFile(
      join(root, 'place_ecc', 'feature', 'density_map', 'rudy-horizontal.csv'),
      '0,1',
      'utf8',
    )
    await writeFile(
      join(root, 'place_ecc', 'feature', 'density_map', 'notes.txt'),
      'ignore',
      'utf8',
    )

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'place', id: 'maps' })

    expect(result).toMatchObject({
      step: 'place',
      id: 'maps',
      response: 'available',
      info: {
        cell_density: {
          path: join(root, 'place_ecc', 'feature', 'density_map', 'cell_density.csv'),
          info: [],
        },
        'rudy-horizontal': {
          path: join(root, 'place_ecc', 'feature', 'density_map', 'rudy-horizontal.csv'),
          info: [],
        },
      },
      missing: [],
    })
    expect(result.info).not.toHaveProperty('notes')
    expect(result.info).not.toHaveProperty('map')
  })

  it('includes index messages when a step is not found because flow and parameters are missing', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'place', id: 'config' })

    expect(result).toMatchObject({
      response: 'missing',
      info: {},
      missing: [],
    })
    expect(result.message).toEqual(
      expect.arrayContaining([
        `Workspace step not found: place`,
        `Missing workspace parameters: ${join(root, 'home', 'parameters.json')}`,
        `Missing workspace flow: ${join(root, 'home', 'flow.json')}`,
      ]),
    )
  })

  it('exposes planned yosys resource keys in the index', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await writeJson(join(root, 'home', 'parameters.json'), {
      Design: 'gcd',
      'Top module': 'gcd',
      PDK: 'ics55',
    })
    await writeJson(join(root, 'home', 'flow.json'), {
      steps: [
        { name: 'Synthesis', tool: 'yosys', state: 'Success', runtime: '', info: {} },
      ],
    })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()
    const resources = index.flow.steps[0].resources

    expect(resources.output.fixed_verilog).toMatchObject({
      path: join(root, 'Synthesis_yosys', 'output', 'gcd_Synthesis_fixed.v'),
      kind: 'output',
    })
    expect(resources.output.fixedVerilog).toBeUndefined()
    expect(resources.feature.generic_stat).toMatchObject({
      path: join(root, 'Synthesis_yosys', 'feature', 'Synthesis_generic_stat.json'),
      kind: 'analysis',
    })
    expect(resources.feature.genericStat).toBeUndefined()
  })

  it('resolves yosys analysis from planned metrics, feature, and report paths', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await mkdir(join(root, 'Synthesis_yosys', 'analysis'), { recursive: true })
    await mkdir(join(root, 'Synthesis_yosys', 'feature'), { recursive: true })
    await mkdir(join(root, 'Synthesis_yosys', 'report'), { recursive: true })
    await writeJson(join(root, 'home', 'parameters.json'), {
      Design: 'gcd',
      'Top module': 'gcd',
      PDK: 'ics55',
    })
    await writeJson(join(root, 'home', 'flow.json'), {
      steps: [
        { name: 'Synthesis', tool: 'yosys', state: 'Success', runtime: '', info: {} },
      ],
    })
    await writeFile(
      join(root, 'Synthesis_yosys', 'analysis', 'qor_metrics.json'),
      '{}',
      'utf8',
    )
    await writeFile(
      join(root, 'Synthesis_yosys', 'feature', 'Synthesis_stat.json'),
      '{}',
      'utf8',
    )
    await writeFile(
      join(root, 'Synthesis_yosys', 'report', 'Synthesis_stat.json'),
      '{}',
      'utf8',
    )
    await writeFile(
      join(root, 'Synthesis_yosys', 'report', 'Synthesis_check.rpt'),
      'ok',
      'utf8',
    )

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const result = await service.resolveStepInfo({ step: 'synthesis', id: 'analysis' })

    expect(result).toMatchObject({
      step: 'Synthesis',
      id: 'analysis',
      response: 'available',
      info: {
        metrics: join(root, 'Synthesis_yosys', 'analysis', 'qor_metrics.json'),
        'data summary': join(root, 'Synthesis_yosys', 'feature', 'Synthesis_stat.json'),
        'step report': {
          stat: join(root, 'Synthesis_yosys', 'report', 'Synthesis_stat.json'),
          check: join(root, 'Synthesis_yosys', 'report', 'Synthesis_check.rpt'),
        },
      },
      missing: [],
    })
    expect(result.info['data summary']).not.toBe(
      join(root, 'Synthesis_yosys', 'analysis', 'Synthesis_summary.json'),
    )
  })

  it('marks the index missing when parameters or flow files are absent', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('missing')
    expect(index.parameters).toBeNull()
    expect(index.flow.steps).toEqual([])
    expect(index.messages).toEqual(
      expect.arrayContaining([
        `Missing workspace parameters: ${join(root, 'home', 'parameters.json')}`,
        `Missing workspace flow: ${join(root, 'home', 'flow.json')}`,
      ]),
    )
  })

  it('marks the index error when workspace JSON is malformed', async () => {
    const root = await tempWorkspace()
    await mkdir(join(root, 'home'), { recursive: true })
    await writeFile(join(root, 'home', 'parameters.json'), '{', 'utf8')
    await writeJson(join(root, 'home', 'flow.json'), { steps: [] })

    const service = new WorkspaceResourceService({ projectScopeProvider: provider(root) })
    const index = await service.getIndex()

    expect(index.status).toBe('error')
    expect(index.messages.join('\n')).toContain('Failed to parse')
  })
})
