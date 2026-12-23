import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  symlink,
  unlink,
  writeFile,
} from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  ENGINEERING_SNAPSHOT_MAX_BYTES,
  projectManifestForPresentation,
  type EccProjectManifest,
  type EccPersistedEngineeringSnapshot,
} from '@ecos-studio/shared'
import {
  PROJECT_FINDINGS_ARTIFACT_MAX_BYTES,
  ProjectManagementReadService,
} from './projectManagementReadService'

const temporaryDirectories: string[] = []

function engineeringSnapshot(): EccPersistedEngineeringSnapshot {
  return {
    artifacts: [],
    cause: 'workspace.created',
    checklist: { items: [] },
    flow: { steps: [] },
    hotspotPreview: { hotspotCount: 0, hotspots: [], hotspotsTruncated: false },
    metrics: [],
    parameters: {},
    schemaVersion: 6,
    signoffAssessment: { status: 'ready', groups: [], risks: [] },
    timingPreview: { issueCount: 0, issues: [], issuesTruncated: false },
    workspaceId: 'engineering-workspace',
    workspaceRevision: 1,
  }
}

async function createProject(): Promise<{ projectRoot: string; workspaceRoot: string }> {
  const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-project-management-read-'))
  temporaryDirectories.push(projectRoot)
  const workspaceRoot = join(projectRoot, 'ws_0001')
  await mkdir(join(workspaceRoot, 'home'), { recursive: true })

  const now = '2026-08-09T00:00:00.000Z'
  const manifest = {
    schema_version: 1,
    project_id: 'proj_gcd',
    name: 'gcd',
    design_name: 'gcd',
    root_path: projectRoot,
    created_at: now,
    updated_at: now,
    objectives: {},
    workspaces: [
      {
        workspace_id: 'ws_0001',
        name: 'ws_0001',
        workspace_path: 'ws_0001',
        source_workspace_id: null,
        lifecycle: 'active',
        created_at: now,
        updated_at: now,
      },
    ],
    mpc: null,
    best_workspace: null,
    qor_baseline: null,
  }
  await writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))
  return { projectRoot, workspaceRoot }
}

async function declareExternalWorkspace(
  projectRoot: string,
  workspaceRoot: string,
): Promise<void> {
  const manifestPath = join(projectRoot, 'project.json')
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as {
    workspaces: Array<Record<string, unknown>>
  }
  const now = '2026-08-09T00:00:00.000Z'
  manifest.workspaces.push({
    workspace_id: 'ws_external',
    name: 'external',
    workspace_path: workspaceRoot,
    source_workspace_id: null,
    lifecycle: 'active',
    created_at: now,
    updated_at: now,
  })
  await writeFile(manifestPath, JSON.stringify(manifest))
}

function createReadService(
  readStepConfiguration?: (
    workspacePath: string,
    step: string,
  ) => Promise<import('@ecos-studio/shared').EccWorkspaceStepConfigurationReadResult>,
  readWorkspaceConfiguration?: (
    workspacePath: string,
  ) => Promise<import('./projectManagementReadService').ProjectWorkspaceConfiguration>,
): ProjectManagementReadService {
  return new ProjectManagementReadService(
    {
      discover: async () => null,
      load: async (projectRoot) =>
        projectManifestForPresentation(
          JSON.parse(
            await readFile(join(projectRoot, 'project.json'), 'utf8'),
          ) as EccProjectManifest,
          projectRoot,
        ),
    },
    readStepConfiguration,
    readWorkspaceConfiguration,
  )
}

describe('ProjectManagementReadService', () => {
  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })

  it('reads a historical project and its declared workspace without an active workspace scope', async () => {
    const { projectRoot } = await createProject()
    const service = createReadService()

    await expect(service.readManifest(projectRoot)).resolves.toMatchObject({
      project_id: 'proj_gcd',
      workspaces: [{ workspace_id: 'ws_0001' }],
    })
    await expect(service.listProjectEntries(projectRoot)).resolves.toEqual([
      'project.json',
      'ws_0001',
    ])
  })

  it('reads step configuration from an exactly declared external workspace', async () => {
    const container = await mkdtemp(join(tmpdir(), 'ecos-project-external-read-'))
    temporaryDirectories.push(container)
    const projectRoot = join(container, 'project')
    const workspaceRoot = join(container, 'external', 'recovered')
    await mkdir(join(projectRoot), { recursive: true })
    await mkdir(join(workspaceRoot, 'home'), { recursive: true })
    const now = '2026-08-09T00:00:00.000Z'
    const manifest = {
      schema_version: 1,
      project_id: 'proj_gcd',
      name: 'gcd',
      design_name: 'gcd',
      root_path: projectRoot,
      created_at: now,
      updated_at: now,
      objectives: {},
      workspaces: [
        {
          workspace_id: 'recovered',
          name: 'recovered',
          workspace_path: workspaceRoot,
          source_workspace_id: null,
          lifecycle: 'active',
          created_at: now,
          updated_at: now,
        },
      ],
      mpc: null,
      best_workspace: null,
      qor_baseline: null,
    }
    await writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))
    await writeFile(join(workspaceRoot, 'home', 'flow.json'), '{"steps":[]}')
    const readStepConfiguration = vi.fn().mockResolvedValue({
      options: {},
      step: 'CTS',
      stepId: 'CTS',
      status: 'available',
      workspaceId: 'recovered',
      workspaceRevision: 1,
    })
    const service = createReadService(readStepConfiguration)

    await expect(service.readManifest(projectRoot)).resolves.toMatchObject({
      workspaces: [{ workspace_id: 'recovered' }],
    })
    await expect(
      service.readWorkspaceStepConfiguration({
        projectRoot,
        step: 'CTS',
        workspacePath: workspaceRoot,
      }),
    ).resolves.toMatchObject({ step: 'CTS' })
    await expect(
      service.readWorkspaceStepConfiguration({
        projectRoot,
        step: 'CTS',
        workspacePath: join(container, 'external'),
      }),
    ).rejects.toThrow('not declared')
  })

  it('keeps declared workspaces readable when another external workspace is missing', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const content = JSON.parse(
      await readFile(join(projectRoot, 'project.json'), 'utf8'),
    ) as { workspaces: Array<Record<string, unknown>> }
    content.workspaces.push({
      workspace_id: 'missing',
      workspace_path: join(projectRoot, '..', 'missing-external'),
    })
    await writeFile(join(projectRoot, 'project.json'), JSON.stringify(content))
    const readStepConfiguration = vi.fn().mockResolvedValue({
      options: {},
      step: 'CTS',
      stepId: 'CTS',
      status: 'available',
      workspaceId: 'ws_0001',
      workspaceRevision: 1,
    })
    const service = createReadService(readStepConfiguration)

    await expect(service.readManifest(projectRoot)).resolves.toMatchObject({
      workspaces: [{ workspace_id: 'ws_0001' }, { workspace_id: 'missing' }],
    })
    await expect(
      service.readWorkspaceStepConfiguration({
        projectRoot,
        step: 'CTS',
        workspacePath: workspaceRoot,
      }),
    ).resolves.toMatchObject({ step: 'CTS' })
  })

  it('derives the project root from the selected manifest directory', async () => {
    const { projectRoot } = await createProject()
    const manifest = JSON.parse(
      await readFile(join(projectRoot, 'project.json'), 'utf8'),
    ) as {
      root_path: string
    }
    manifest.root_path = '/old/location/gcd'
    await writeFile(join(projectRoot, 'project.json'), JSON.stringify(manifest))

    await expect(createReadService().readManifest(projectRoot)).resolves.toMatchObject({
      root_path: projectRoot,
    })
  })

  it('authorizes the manifest file when resolving a read-scoped project root', async () => {
    const { projectRoot } = await createProject()
    const access = vi.fn(async (path: string) => path)
    const service = new ProjectManagementReadService(
      {
        discover: async () => null,
        load: async () => {
          throw new Error('manifest load is unused')
        },
      },
      undefined,
      undefined,
      access,
    )

    await expect(service.resolveProjectRoot(projectRoot)).resolves.toBe(projectRoot)
    expect(access).toHaveBeenCalledWith(join(projectRoot, 'project.json'))
  })

  it('reuses workspace design defaults without treating generated timing as project input', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const manifestPath = join(projectRoot, 'project.json')
    const original = JSON.parse(await readFile(manifestPath, 'utf8'))
    await writeFile(
      manifestPath,
      JSON.stringify({
        ...original,
        base_design: { sdc: 'timing_constraints_template.tcl' },
      }),
    )
    const readWorkspaceConfiguration = vi.fn().mockResolvedValue({
      workspaceSpec: {
        design: { name: 'gcd', topModule: 'gcd_top', clockPort: 'clk_i' },
        inputs: [
          { inputId: 'rtl-main', role: 'rtl' },
          { inputId: 'rtl-helper', role: 'rtl' },
          { inputId: 'constraints', role: 'sdc' },
        ],
      },
      workspaceBindings: {
        inputs: {
          'rtl-main': `${workspaceRoot}/origin/gcd.v`,
          'rtl-helper': `${workspaceRoot}/origin/helper.sv`,
          constraints: `${workspaceRoot}/origin/pre_CTS/TYP_25_TYPICAL.tcl`,
        },
      },
    })

    const manifest = await createReadService(
      undefined,
      readWorkspaceConfiguration,
    ).readManifest(projectRoot)

    expect(readWorkspaceConfiguration).toHaveBeenCalledWith(workspaceRoot)
    expect(manifest?.base_design).toMatchObject({
      clock: 'clk_i',
      rtl_list: [`${workspaceRoot}/origin/gcd.v`, `${workspaceRoot}/origin/helper.sv`],
      sdc: 'timing_constraints_template.tcl',
      top_module: 'gcd_top',
    })
  })

  it('rejects undeclared workspaces for Step Configuration reads', async () => {
    const { projectRoot } = await createProject()
    const undeclaredWorkspace = join(projectRoot, 'ws_0002')
    await mkdir(undeclaredWorkspace)
    const service = createReadService(vi.fn())

    await expect(
      service.readWorkspaceStepConfiguration({
        projectRoot,
        step: 'CTS',
        workspacePath: undeclaredWorkspace,
      }),
    ).rejects.toThrow('not declared')
  })

  it('throws ENOTDIR when the project root exists but is not a directory', async () => {
    const { projectRoot } = await createProject()
    const filePath = join(projectRoot, 'not-a-project')
    await writeFile(filePath, 'not a directory')
    const service = createReadService()

    await expect(service.readManifest(filePath)).rejects.toMatchObject({
      code: 'ENOTDIR',
    })
  })

  it('throws ENOENT when the project root directory is gone', async () => {
    const missingRoot = join(tmpdir(), `ecos-project-management-missing-${Date.now()}`)
    const service = createReadService()

    await expect(service.readManifest(missingRoot)).rejects.toMatchObject({
      code: 'ENOENT',
    })
  })

  it('returns null when discovering a directory that does not exist yet', async () => {
    const projectRoot = await mkdtemp(join(tmpdir(), 'ecos-project-discovery-'))
    temporaryDirectories.push(projectRoot)
    const service = createReadService()

    await expect(
      service.discoverProject(join(projectRoot, 'pending-workspace')),
    ).resolves.toBeNull()
  })

  it('reads an empty project root without mutating it', async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), 'ecos-project-management-empty-'))
    temporaryDirectories.push(emptyRoot)
    const load = vi.fn()
    const service = new ProjectManagementReadService({
      discover: async () => null,
      load,
    })

    await expect(service.readManifest(emptyRoot)).resolves.toBeNull()
    expect(load).not.toHaveBeenCalled()
    await expect(readdir(emptyRoot)).resolves.toEqual([])
  })

  it('still delegates legacy runs layouts to the manifest reader', async () => {
    const legacyRoot = await mkdtemp(join(tmpdir(), 'ecos-project-management-legacy-'))
    temporaryDirectories.push(legacyRoot)
    await mkdir(join(legacyRoot, 'runs', 'ws_0001'), { recursive: true })
    const manifest = projectManifestForPresentation(
      {
        schema_version: 1,
        project_id: 'proj_legacy',
        name: 'legacy',
        design_name: 'legacy',
        description: '',
        root_path: legacyRoot,
        created_at: '2026-08-09T00:00:00.000Z',
        updated_at: '2026-08-09T00:00:00.000Z',
        objectives: { primary: 'timing', directions: {} },
        base_design: { parameters: {}, rtl_list: [] },
        workspaces: [],
        mpc: null,
        best_workspace: null,
        qor_baseline: null,
      } as EccProjectManifest,
      legacyRoot,
    )
    const load = vi.fn().mockResolvedValue(manifest)
    const service = new ProjectManagementReadService({
      discover: async () => null,
      load,
    })

    await expect(service.readManifest(legacyRoot)).resolves.toBe(manifest)
    expect(load).toHaveBeenCalledWith(legacyRoot)
  })

  it('requires a valid manifest before listing project root entries', async () => {
    const emptyRoot = await mkdtemp(join(tmpdir(), 'ecos-project-management-empty-'))
    temporaryDirectories.push(emptyRoot)
    const service = createReadService()

    await expect(service.listProjectEntries(emptyRoot)).rejects.toThrow(
      'Project manifest does not exist.',
    )
  })

  it('reads Step Options through the ECC domain reader', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const readStepConfiguration = vi.fn().mockResolvedValue({
      options: { cts_buf_list: 'BUF' },
      status: 'available',
      step: 'CTS',
      stepId: 'CTS',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    const service = createReadService(readStepConfiguration)

    await expect(
      service.readWorkspaceStepConfiguration({
        projectRoot,
        step: 'CTS',
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      options: { cts_buf_list: 'BUF' },
      step: 'CTS',
      stepId: 'CTS',
      status: 'available',
      workspaceId: 'workspace-1',
      workspaceRevision: 1,
    })
    expect(readStepConfiguration).toHaveBeenCalledWith(workspaceRoot, 'CTS')
  })

  it('reads and validates one persisted Engineering Snapshot without a Runtime session', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const text = JSON.stringify(engineeringSnapshot())
    await writeFile(join(workspaceRoot, 'home', 'engineering-snapshot.json'), text)

    const result = await createReadService().readEngineeringSnapshot({
      projectRoot,
      workspacePath: workspaceRoot,
    })

    expect(result).toMatchObject({
      ok: true,
      readBytes: Buffer.byteLength(text),
      sections: {
        artifacts: { status: 'ready' },
        checklist: { status: 'ready' },
        flow: { status: 'ready' },
        hotspotPreview: { status: 'ready' },
        metrics: { status: 'ready' },
        signoff: { status: 'ready' },
        timingPreview: { status: 'ready' },
      },
      snapshot: {
        workspaceId: 'engineering-workspace',
        workspaceRevision: 1,
      },
    })
  })

  it('enriches available qorSnapshotExtension with additive V5 fields from sibling home/qor_report.json', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const snapshot = {
      ...engineeringSnapshot(),
      qorSnapshotExtension: {
        schemaVersion: 1,
        scoringEngine: 'qor-v4',
        status: 'available',
        score: 0,
        scalarStatus: 'FAIL',
        profile: 'timing_critical',
        qphys: {
          timing: { value: 45, state: 'FAIL', featureIds: ['F_STA_SETUP_WNS'] },
        },
        feasibility: { status: 'PHYSICAL_FAIL', gates: [] },
        evidence: {
          index: 90,
          state: 'HIGH',
          integrity: 1,
          coverage: 1,
          consistency: 1,
        },
        diagnoses: [],
        inflation: {
          iPlace: null,
          iRoute: null,
          iTotal: null,
          congestionSeverity: 0.2,
          compatibilityStatus: 'EXACT_COMPATIBLE',
        },
        power: { totalUw: 50, budgetUw: null, sourceKind: 'signoff', corner: 'tt' },
        artifactIds: [],
      },
    }
    const text = JSON.stringify(snapshot)
    await writeFile(join(workspaceRoot, 'home', 'engineering-snapshot.json'), text)
    await writeFile(
      join(workspaceRoot, 'home', 'qor_report.json'),
      JSON.stringify({
        schema_version: 3,
        scoring_engine: 'qor-v4',
        design: 'gcd',
        workspace: workspaceRoot,
        timestamp: '2026-12-23T00:00:00.000Z',
        profile: 'timing_critical',
        tclk_ns: 10,
        feasibility: {
          status: 'PHYSICAL_FAIL',
          verdict: 'TIMING_FAIL',
          failure_domain: 'timing_only',
          closure_gap: 'Setup WNS -0.22 ns',
          gates: [],
        },
        evidence: {
          index: 90,
          state: 'HIGH',
          integrity: 1,
          coverage: 1,
          consistency: 1,
        },
        qor_record: Object.fromEntries(
          ['timing', 'interconnect', 'area', 'power', 'robustness'].map((key) => [
            key,
            { key, value: 80, state: 'PASS', features: [] },
          ]),
        ),
        scalar_summary: {
          score: 0,
          status: 'FAIL',
          profile: 'timing_critical',
          weights: {},
        },
        quality_potential_summary: {
          score: 77.5,
          status: 'YELLOW',
          profile: 'timing_critical',
          weights: {},
        },
        diagnoses: [],
        prescriptions: [
          {
            priority_rank: 1,
            priority_tier: 1,
            root_cause_code: 'setup.caused_by_congestion',
            title: 'Relieve placement congestion',
            summary: 'Reduce floorplan.core_util to 0.42.',
            rerun_from_step: 'floorplan',
            recommended_recipe: 'congestion_9t',
            param_patch: { 'floorplan.core_util': 0.42 },
            cli_command: 'ecc param apply --set floorplan.core_util=0.42',
            expected_impact: '+0.20 ns WNS',
            guardrails: ['Check die area fit'],
            escalation: null,
            confidence: 'HIGH',
          },
        ],
        inflation: {
          i_place: null,
          i_route: null,
          i_total: null,
          congestion_severity: 0.2,
          compatibility_status: 'EXACT_COMPATIBLE',
        },
        flow_steps: {},
        config_warnings: [],
      }),
    )

    const result = await createReadService().readEngineeringSnapshot({
      projectRoot,
      workspacePath: workspaceRoot,
    })

    expect(result).toMatchObject({
      ok: true,
      readBytes: Buffer.byteLength(text),
      sections: {
        qorSnapshotExtension: {
          status: 'ready',
          data: {
            qualityPotentialScore: 77.5,
            qualityPotentialStatus: 'YELLOW',
            feasibility: {
              status: 'PHYSICAL_FAIL',
              verdict: 'TIMING_FAIL',
              failureDomain: 'timing_only',
              closureGap: 'Setup WNS -0.22 ns',
            },
            prescriptions: [
              {
                priorityRank: 1,
                rootCauseCode: 'setup.caused_by_congestion',
                rerunFromStep: 'floorplan',
              },
            ],
          },
        },
      },
    })
  })

  it('loads the matching stale predecessor without replacing the current Revision', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const stale = engineeringSnapshot()
    const current = {
      ...engineeringSnapshot(),
      workspaceRevision: 2,
      stalePredecessor: {
        workspaceRevision: 1,
        invalidatedStepIds: ['Place', 'CTS'],
      },
    }
    await writeFile(
      join(workspaceRoot, 'home', 'engineering-snapshot.json'),
      JSON.stringify(current),
    )
    await writeFile(
      join(workspaceRoot, 'home', 'engineering-snapshot.stale.json'),
      JSON.stringify(stale),
    )

    const result = await createReadService().readEngineeringSnapshot({
      projectRoot,
      workspacePath: workspaceRoot,
    })

    expect(result).toMatchObject({
      ok: true,
      snapshot: { workspaceRevision: 2 },
      staleSnapshot: {
        ok: true,
        snapshot: { workspaceRevision: 1 },
      },
    })
  })

  it('returns a stable reason when the Engineering Snapshot is missing', async () => {
    const { projectRoot, workspaceRoot } = await createProject()

    await expect(
      createReadService().readEngineeringSnapshot({
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      ok: false,
      readBytes: 0,
      issue: { code: 'ENGINEERING_SNAPSHOT_MISSING' },
    })
  })

  it('returns a stable reason for an unsupported Engineering Snapshot schema', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    await writeFile(
      join(workspaceRoot, 'home', 'engineering-snapshot.json'),
      JSON.stringify({ ...engineeringSnapshot(), schemaVersion: 99 }),
    )

    await expect(
      createReadService().readEngineeringSnapshot({
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toMatchObject({
      ok: false,
      issue: { code: 'ENGINEERING_SNAPSHOT_SCHEMA_UNSUPPORTED' },
    })
  })

  it('rejects a declared Workspace symlink that resolves outside the Project', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const outside = await mkdtemp(join(tmpdir(), 'ecos-project-workspace-outside-'))
    temporaryDirectories.push(outside)
    await mkdir(join(outside, 'home'))
    await writeFile(
      join(outside, 'home', 'engineering-snapshot.json'),
      JSON.stringify(engineeringSnapshot()),
    )
    await rm(workspaceRoot, { recursive: true })
    await symlink(outside, workspaceRoot, 'dir')

    await expect(
      createReadService().readEngineeringSnapshot({
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      ok: false,
      readBytes: 0,
      issue: { code: 'WORKSPACE_PATH_OUTSIDE_PROJECT' },
    })
  })

  it('reads the Engineering Snapshot of a declared Workspace outside the Project root', async () => {
    const { projectRoot } = await createProject()
    const outside = await mkdtemp(join(tmpdir(), 'ecos-project-workspace-external-'))
    temporaryDirectories.push(outside)
    await mkdir(join(outside, 'home'))
    await writeFile(
      join(outside, 'home', 'engineering-snapshot.json'),
      JSON.stringify(engineeringSnapshot()),
    )
    await declareExternalWorkspace(projectRoot, outside)

    const result = await createReadService().readEngineeringSnapshot({
      projectRoot,
      workspacePath: outside,
    })

    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.snapshot.workspaceId).toBe('engineering-workspace')
    }
  })

  it('rejects an undeclared Workspace path outside the Project root', async () => {
    const { projectRoot } = await createProject()
    const outside = await mkdtemp(join(tmpdir(), 'ecos-project-workspace-undeclared-'))
    temporaryDirectories.push(outside)
    await mkdir(join(outside, 'home'))
    await writeFile(
      join(outside, 'home', 'engineering-snapshot.json'),
      JSON.stringify(engineeringSnapshot()),
    )

    await expect(
      createReadService().readEngineeringSnapshot({
        projectRoot,
        workspacePath: outside,
      }),
    ).resolves.toEqual({
      ok: false,
      readBytes: 0,
      issue: { code: 'WORKSPACE_PATH_OUTSIDE_PROJECT' },
    })
  })

  it('rejects an oversized Engineering Snapshot before parsing with exact sizes', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    await writeFile(
      join(workspaceRoot, 'home', 'engineering-snapshot.json'),
      Buffer.alloc(ENGINEERING_SNAPSHOT_MAX_BYTES + 1),
    )

    await expect(
      createReadService().readEngineeringSnapshot({
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      ok: false,
      readBytes: ENGINEERING_SNAPSHOT_MAX_BYTES + 1,
      issue: {
        code: 'ENGINEERING_SNAPSHOT_TOO_LARGE',
        actualSizeBytes: ENGINEERING_SNAPSHOT_MAX_BYTES + 1,
        allowedSizeBytes: ENGINEERING_SNAPSHOT_MAX_BYTES,
      },
    })
  })

  it('defers Artifact realpath validation until the declared Artifact is requested', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const outside = join(projectRoot, 'outside.json')
    const reference = 'sta_ecc/analysis/qor_metrics.json'
    await writeFile(outside, '{}')
    await mkdir(join(workspaceRoot, 'sta_ecc', 'analysis'), { recursive: true })
    await symlink(outside, join(workspaceRoot, reference))
    const snapshot = engineeringSnapshot()
    snapshot.artifacts.push({
      artifactId: 'artifact-metrics',
      availability: 'available',
      kind: 'qor_metrics',
      name: 'qor_metrics.json',
      reference,
      stepId: 'sta',
    })
    await writeFile(
      join(workspaceRoot, 'home', 'engineering-snapshot.json'),
      JSON.stringify(snapshot),
    )

    const service = createReadService()
    const result = await service.readEngineeringSnapshot({
      projectRoot,
      workspacePath: workspaceRoot,
    })

    expect(result.ok && result.sections.artifacts).toEqual({
      status: 'ready',
      data: snapshot.artifacts,
      issues: [],
    })
    await expect(
      service.readVerifiedArtifact({
        artifact: { reference },
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toMatchObject({
      ok: false,
      code: 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE',
    })
  })

  it('reads bounded artifacts by reference and returns the current file content', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const reference = 'route_ecc/analysis/qor_metrics.json'
    const path = join(workspaceRoot, reference)
    const valid = '{"schema_version":3,"metrics":[]}'
    await mkdir(join(workspaceRoot, 'route_ecc', 'analysis'), { recursive: true })
    await writeFile(path, valid)
    const request = () => ({
      artifacts: [{ reference }],
      projectRoot,
      workspacePath: workspaceRoot,
    })
    const service = createReadService()

    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: { [reference]: valid },
    })
    await expect(
      service.readVerifiedArtifact({
        projectRoot,
        workspacePath: workspaceRoot,
        artifact: { reference },
      }),
    ).resolves.toEqual({ ok: true, bytes: new TextEncoder().encode(valid) })

    const modified = '{"schema_version":3,"metrics":[{"id":"wns"}]}'
    await writeFile(path, modified)
    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: { [reference]: modified },
    })
    await expect(
      service.readVerifiedArtifact({
        projectRoot,
        workspacePath: workspaceRoot,
        artifact: { reference },
      }),
    ).resolves.toEqual({ ok: true, bytes: new TextEncoder().encode(modified) })

    await writeFile(path, 'not json')
    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: {},
      issues: [{ code: 'FINDINGS_ARTIFACT_INVALID_JSON', reference }],
    })

    await writeFile(path, 'x'.repeat(PROJECT_FINDINGS_ARTIFACT_MAX_BYTES + 1))
    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: {},
      issues: [{ code: 'FINDINGS_ARTIFACT_TOO_LARGE', reference }],
    })

    await unlink(path)
    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: {},
      issues: [{ code: 'ARTIFACT_REFERENCE_MISSING', reference }],
    })

    const outside = join(projectRoot, 'outside-findings.json')
    await writeFile(outside, valid)
    await symlink(outside, path)
    await expect(service.readVerifiedArtifacts(request())).resolves.toEqual({
      ok: true,
      texts: {},
      issues: [{ code: 'ARTIFACT_REFERENCE_OUTSIDE_WORKSPACE', reference }],
    })
  })

  it('reads overview summaries in bounded artifact batches', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const references = Array.from(
      { length: 5 },
      (_, index) => `step_${index}_ecc/analysis/qor_summary.json`,
    )
    for (const [index, reference] of references.entries()) {
      await mkdir(join(workspaceRoot, `step_${index}_ecc`, 'analysis'), {
        recursive: true,
      })
      await writeFile(
        join(workspaceRoot, reference),
        JSON.stringify({ schema_version: 4, step: `step_${index}` }),
      )
    }
    const service = createReadService()

    await expect(
      service.readStepAnalysisSummaries({
        artifacts: references.map((reference) => ({ reference })),
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      ok: true,
      texts: Object.fromEntries(
        references.map((reference, index) => [
          reference,
          JSON.stringify({ schema_version: 4, step: `step_${index}` }),
        ]),
      ),
    })
  })

  it('keeps valid current artifacts when another artifact is unavailable', async () => {
    const { projectRoot, workspaceRoot } = await createProject()
    const validReference = 'route_ecc/analysis/qor_metrics.json'
    const missingReference = 'route_ecc/analysis/missing.json'
    const valid = '{"schema_version":3,"metrics":[]}'
    await mkdir(join(workspaceRoot, 'route_ecc', 'analysis'), { recursive: true })
    await writeFile(join(workspaceRoot, validReference), valid)
    const service = createReadService()

    await expect(
      service.readVerifiedArtifacts({
        artifacts: [{ reference: validReference }, { reference: missingReference }],
        projectRoot,
        workspacePath: workspaceRoot,
      }),
    ).resolves.toEqual({
      ok: true,
      texts: { [validReference]: valid },
      issues: [{ code: 'ARTIFACT_REFERENCE_MISSING', reference: missingReference }],
    })
  })
})
