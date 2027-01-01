import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { PdkInventoryService } from './pdkInventoryService'
import { ProjectEccConfigService } from './projectEccConfigService'
import { describe, expect, it, vi, onTestFinished } from 'vitest'
import {
  authorizeBackendProjectRootForCreate,
  commitDeferredWorkspacePdkBinding,
  prepareWorkspaceCreateBinding,
  prepareWorkspaceCreateBindingPlan,
  prepareWorkspaceOpenBinding,
  previewWorkspaceCreateBinding,
} from './workspacePdkBindings'

function createDependencies(
  requirement: Record<string, unknown> = {
    familyId: 'ics55',
    version: '2.0.0',
    mode: 'manual',
    files: [
      { fileId: 'tech', role: 'tech', reference: 'tech.lef' },
      { fileId: 'lef', role: 'lef', reference: 'cells.lef' },
      { fileId: 'lib', role: 'liberty', reference: 'typ.lib' },
    ],
    mpc: {
      resourceId: 'mpc:frame',
      version: '2.0.0',
      designId: 'gcd',
      sourceHash: 'hash',
    },
  },
) {
  const callRuntime = vi.fn().mockResolvedValueOnce(requirement).mockResolvedValueOnce({
    projectId: 'proj_demo',
    projectRoot: '/projects/demo',
  })
  return {
    callRuntime,
    dependencies: {
      eccRuntimeService: {
        discoverProject: (directory: string) =>
          callRuntime('project.discover', { directory }),
        readWorkspaceBindingRequirement: (directory: string) =>
          callRuntime('workspace.binding_requirement', { directory }),
      },
      pdkInventoryService: {
        bindInstallation: vi.fn(),
        previewWorkspaceInstallation: vi.fn().mockResolvedValue({
          id: 'pdk:ics55:new',
          root: '/pdks/ics55',
          version: '1.0.0',
        }),
        resolveBinding: vi.fn(),
        validateWorkspace: vi
          .fn()
          .mockResolvedValue({ root: '/pdks/ics55', version: '2.0.0' }),
      },
      projectManagementReadService: {
        readManifest: vi.fn(),
      },
      resourceManagerService: {
        getResource: vi.fn().mockResolvedValue({
          installed_version: '2.0.0',
          status: 'installed',
        }),
        readMpcSpec: vi.fn().mockResolvedValue({
          resource_id: 'mpc:frame',
          installed_version: '2.0.0',
          spec_path: '/mpcs/frame/2.0.0/spec/spec.json.in',
          spec: {
            designs: [
              {
                design_name: 'gcd',
                core_template: { name: 'frame', minimum_area: 100 },
              },
            ],
          },
        }),
      },
    },
  }
}

describe('prepareWorkspaceOpenBinding', () => {
  it.each([
    { familyId: 'ics55', version: 'incompatible', mode: 'default' },
    { name: 'icsprout55', bindingVersion: 'incompatible', mode: 'manual' },
    { familyId: 'ICS-55', version: 'v2', bindingVersion: '0.9.0' },
    { familyId: 'ICS55', version: '0.9.0', bindingVersion: '2.0.0' },
  ])(
    'rejects an incompatible ICS55 version in %j before looking up an installation',
    async (pdk) => {
      const { dependencies } = createDependencies(pdk)
      await expect(
        prepareWorkspaceOpenBinding(dependencies, '/projects/demo/runs/workspace'),
      ).rejects.toThrow(/ICS55 9T/)
      expect(dependencies.pdkInventoryService.validateWorkspace).not.toHaveBeenCalled()
    },
  )

  it('resolves portable PDK and MPC requirements on the current machine', async () => {
    const { dependencies } = createDependencies()

    await expect(
      prepareWorkspaceOpenBinding(dependencies, '/projects/demo/runs/workspace'),
    ).resolves.toEqual({
      directory: '/projects/demo/runs/workspace',
      workspaceBindings: {
        inputs: {},
        pdk: {
          root: '/pdks/ics55',
          version: '2.0.0',
          files: {
            tech: '/pdks/ics55/tech.lef',
            lef: '/pdks/ics55/cells.lef',
            lib: '/pdks/ics55/typ.lib',
          },
        },
        mpc: { template: { name: 'frame', minimum_area: 100 } },
      },
    })
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement: expect.objectContaining({ familyId: 'ics55', version: null }),
    })
  })

  it('does not match ECC PDK data version against the inventory package version', async () => {
    const { dependencies } = createDependencies({
      familyId: 'ICS55',
      version: 'v2',
      bindingVersion: '2.0.0',
      mode: 'default',
    })
    dependencies.pdkInventoryService.validateWorkspace.mockResolvedValue({
      root: '/pdks/ics55/2.0.0',
      version: '2.0.0',
    })

    await expect(
      prepareWorkspaceOpenBinding(dependencies, '/projects/demo/runs/workspace'),
    ).resolves.toEqual({
      directory: '/projects/demo/runs/workspace',
      workspaceBindings: {
        inputs: {},
        pdk: {
          root: '/pdks/ics55/2.0.0',
          version: '2.0.0',
        },
      },
    })
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement: { familyId: 'ics55', version: null, manualConfig: null },
    })
  })

  it('keeps inspection available when local bindings are unavailable', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.validateWorkspace.mockRejectedValue(
      new Error('not installed'),
    )

    await expect(
      prepareWorkspaceOpenBinding(dependencies, '/projects/demo/runs/workspace'),
    ).resolves.toEqual({ directory: '/projects/demo/runs/workspace' })
  })
})

describe('authorizeBackendProjectRootForCreate', () => {
  it('registers an existing project root without writing any project file', async () => {
    const registerProjectRoot = vi.fn().mockResolvedValue('/projects/test_agent')
    const dependencies = {
      workspaceService: {
        pathExists: vi.fn().mockResolvedValue(true),
        registerProjectRoot,
        writeProjectTextFile: vi.fn(),
      },
    }

    await authorizeBackendProjectRootForCreate(dependencies, {
      commandId: 'create-1',
      projectId: 'proj_test_agent',
      projectRoot: '/projects/test_agent',
      targetDirectory: '/projects/test_agent/ws_0001',
      workspaceBindings: {},
      workspaceSpec: { design: { name: 'test_agent' } },
    })

    expect(registerProjectRoot).toHaveBeenCalledWith('/projects/test_agent')
    expect(dependencies.workspaceService.writeProjectTextFile).not.toHaveBeenCalled()
  })

  it('leaves a not-yet-created project root to ecc init', async () => {
    const registerProjectRoot = vi.fn()
    const dependencies = {
      workspaceService: {
        pathExists: vi.fn().mockResolvedValue(false),
        registerProjectRoot,
        writeProjectTextFile: vi.fn(),
      },
    }

    await authorizeBackendProjectRootForCreate(dependencies, {
      commandId: 'create-2',
      projectRoot: '/projects/fresh',
      targetDirectory: '/projects/fresh/ws_0001',
      workspaceBindings: {},
      workspaceSpec: {},
    })

    expect(registerProjectRoot).not.toHaveBeenCalled()
    expect(dependencies.workspaceService.writeProjectTextFile).not.toHaveBeenCalled()
  })
})

describe('prepareWorkspaceCreateBinding', () => {
  it('updates an existing project binding when the wizard selects another installation', async () => {
    const { dependencies } = createDependencies()
    const requirement = { familyId: 'ics55', manualConfig: null, version: null }
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      installationId: 'pdk:ics55:old',
    })
    dependencies.pdkInventoryService.validateWorkspace.mockResolvedValue({
      root: '/pdks/ics55/new',
      version: null,
    })

    const prepared = await prepareWorkspaceCreateBinding(dependencies, {
      commandId: 'create-rebind',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/runs/workspace',
      pdkInstallationId: 'pdk:ics55:new',
      pdkRequirement: requirement,
      workspaceBindings: { inputs: {}, pdk: { root: '/pdks/ics55/old' } },
      workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    })

    expect(dependencies.pdkInventoryService.bindInstallation).toHaveBeenCalledWith({
      installationId: 'pdk:ics55:new',
      requirement,
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
    })
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement,
    })
    expect(prepared.workspaceBindings.pdk).toMatchObject({
      root: '/pdks/ics55/new',
    })
  })

  it('reuses the persisted Project PDK requirement when the request omits it', async () => {
    const { dependencies } = createDependencies()
    const requirement = { familyId: 'ics55', manualConfig: null, version: null }
    dependencies.projectManagementReadService!.readManifest = vi.fn().mockResolvedValue({
      base_design: { pdk_requirement: requirement },
    })
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})

    await prepareWorkspaceCreateBinding(dependencies, {
      commandId: 'create-1',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/runs/workspace',
      workspaceBindings: { inputs: {}, pdk: { root: '/renderer/pdk' } },
      workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    })

    expect(dependencies.projectManagementReadService.readManifest).toHaveBeenCalledWith(
      '/projects/demo',
    )
    expect(dependencies.pdkInventoryService.resolveBinding).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement,
    })
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement,
    })
  })

  it.each([
    'ecc.toml',
    'params.toml',
    'ECC_PDK_ROOT',
    'project.json',
    'invalid',
    'wrong version',
    'missing',
  ])('checks the imported fork PDK from %s before binding', async (source) => {
    const root = await mkdtemp(join(tmpdir(), 'fork-pdk-'))
    onTestFinished(async () => {
      vi.unstubAllEnvs()
      await rm(root, { recursive: true, force: true })
    })
    const pdk = join(root, source === 'params.toml' ? 'source-kit' : 'kit')
    await mkdir(pdk)
    await mkdir(join(root, 'source', 'home'), { recursive: true })
    await writeFile(
      join(root, 'source', 'home', 'params.toml'),
      source === 'params.toml'
        ? '[pdk]\nname="ics55"\nroot="source-kit"'
        : '[pdk]\nname="ics55"',
    )

    if (source !== 'missing')
      await writeFile(
        join(pdk, 'VERSION'),
        source === 'invalid' ? 'ics55-v1' : 'ics55-v2',
      )
    vi.stubEnv('ECC_PDK_ROOT', source === 'ECC_PDK_ROOT' ? pdk : undefined)
    vi.stubEnv('CHIPCOMPILER_ICS55_PDK_ROOT', undefined)
    if (!['ECC_PDK_ROOT', 'project.json'].includes(source))
      await writeFile(join(root, 'ecc.toml'), '[pdk]\nname="ics55"\nroot="kit"')
    const inventory = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root: async () => ({
        techLef: 'tech.lef',
        cellLefs: ['cell.lef'],
        liberty: ['cell.lib'],
      }),
    })
    const { dependencies } = createDependencies()
    dependencies.projectManagementReadService.readManifest.mockResolvedValue({
      project_id: 'demo',
      root_path: root,
      workspaces: [{ workspace_id: 'source', workspace_path: 'source' }],
      base_design: {
        pdk: 'ics55',
        pdk_root: source === 'project.json' ? pdk : undefined,
        pdk_requirement:
          source === 'wrong version'
            ? { familyId: 'ics55', version: '2.1.0', manualConfig: null }
            : undefined,
      },
    })
    const prepared = prepareWorkspaceCreateBinding(
      {
        ...dependencies,
        projectEccConfigService: new ProjectEccConfigService(vi.fn()),
        pdkInventoryService: inventory,
      },
      {
        commandId: 'fork',
        projectRoot: root,
        projectId: 'demo',
        targetDirectory: join(root, 'new'),
        workspaceBindings: {},
        workspaceSpec: {},
        deriveFrom: { workspaceId: 'source' },
      },
    )
    if (['missing', 'invalid', 'wrong version'].includes(source)) {
      await expect(prepared).rejects.toThrow(/PDK/)
      expect(await inventory.listBindings()).toEqual([])
      expect(await inventory.listInstallations()).toEqual([])
    } else {
      expect((await prepared).workspaceBindings.pdk).toMatchObject({ root: pdk })
      expect(await inventory.listBindings()).toMatchObject([
        { projectId: 'demo', projectRoot: root },
      ])
      expect(await inventory.listInstallations()).toMatchObject([
        { ownership: 'imported', readiness: 'ready', root: pdk },
      ])
    }
  })

  it.each([
    'matching',
    'relocated',
    'missing',
    'explicit mismatch',
    'manual mismatch',
    'wrong family',
  ])('checks the persisted source PDK before binding a fork (%s)', async (scenario) => {
    const root = await mkdtemp(join(tmpdir(), 'fork-bound-pdk-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const home = join(root, 'source', 'home')
    const kit = join(root, 'kit')
    await mkdir(home, { recursive: true })
    await mkdir(kit)
    await mkdir(join(root, 'old-kit'))
    await writeFile(join(kit, 'VERSION'), 'ics55-v2')
    const inventory = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root: async () => ({
        techLef: 'tech.lef',
        cellLefs: ['cell.lef'],
        liberty: ['cell.lib'],
      }),
    })
    const installation = await inventory.importInstallation({
      root: kit,
      familyId: 'ics55',
      displayName: 'ICS55',
    })
    const { dependencies } = createDependencies()
    dependencies.projectManagementReadService.readManifest.mockResolvedValue({
      project_id: 'demo',
      root_path: root,
      workspaces: [{ workspace_id: 'ws_source', workspace_path: 'source' }],
      base_design: { pdk: 'ics55', pdk_root: kit },
    })
    const persisted =
      scenario === 'missing'
        ? 'gone'
        : ['relocated', 'explicit mismatch'].includes(scenario)
          ? 'old-kit'
          : 'kit'
    const config = scenario === 'manual mismatch' ? 'config="home/pdk.json"' : ''
    await writeFile(join(home, 'pdk.json'), JSON.stringify({ root: 'old-kit' }))
    await writeFile(
      join(home, 'params.toml'),
      `[pdk]\nname="${scenario === 'wrong family' ? 'sg13g2' : 'ics55'}"\nroot="${persisted}"\n${config}`,
    )
    const prepared = prepareWorkspaceCreateBinding(
      { ...dependencies, pdkInventoryService: inventory },
      {
        commandId: 'fork',
        projectRoot: root,
        projectId: 'demo',
        targetDirectory: join(root, 'fork'),
        workspaceBindings: {},
        workspaceSpec: {},
        deriveFrom: { workspaceId: 'ws_source' },
        ...(scenario === 'explicit mismatch'
          ? { pdkInstallationId: installation.id }
          : {}),
      },
    )
    if (scenario === 'matching') {
      expect((await prepared).workspaceBindings.pdk).toMatchObject({ root: kit })
      expect(await inventory.listBindings()).toMatchObject([
        { installationId: installation.id },
      ])
    } else {
      await expect(prepared).rejects.toThrow(/source workspace PDK/i)
      expect(await inventory.listBindings()).toEqual([])
    }
  })

  it('resolves the ECC manifest PDK family through inventory only for derived workspaces', async () => {
    const root = await mkdtemp(join(tmpdir(), 'fork-family-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    await mkdir(join(root, 'ws_active', 'home'), { recursive: true })
    await writeFile(join(root, 'ws_active', 'home', 'params.toml'), '[pdk]\nname="ics55"')
    const { dependencies } = createDependencies()
    dependencies.projectManagementReadService.readManifest.mockResolvedValue({
      root_path: root,
      project_id: 'proj_demo',
      workspaces: [{ workspace_id: 'ws_active', workspace_path: 'ws_active' }],
      base_design: { pdk: 'ics55', pdk_root: '/original/pdks/ics55' },
    })
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})
    const request = {
      commandId: 'create-1',
      projectId: 'proj_demo',
      projectRoot: root,
      targetDirectory: join(root, 'ws_fork'),
      workspaceBindings: {},
      workspaceSpec: {},
    }

    await expect(prepareWorkspaceCreateBinding(dependencies, request)).rejects.toThrow(
      'PDK Requirement is required for backend workspace creation',
    )
    const prepared = await prepareWorkspaceCreateBinding(dependencies, {
      ...request,
      deriveFrom: { workspaceId: 'ws_active' },
    })

    const bindingRequest = {
      projectId: request.projectId,
      projectRoot: request.projectRoot,
      requirement: { familyId: 'ics55', version: null, manualConfig: null },
    }
    expect(dependencies.pdkInventoryService.resolveBinding).toHaveBeenCalledWith(
      bindingRequest,
    )
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith(
      bindingRequest,
    )
    expect(prepared.workspaceBindings.pdk).toEqual({ root: '/pdks/ics55' })
    expect(prepared.workspaceSpec.pdk).toEqual({ familyId: 'ics55' })
  })

  it('rebinds the explicitly selected Installation instead of reusing a stale Binding', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      installationId: 'pdk:ics55:local:stale',
    })

    await prepareWorkspaceCreateBinding(dependencies, {
      commandId: 'create-1',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/runs/workspace',
      pdkInstallationId: 'pdk:ics55:managed:2.0.0',
      pdkRequirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
      workspaceBindings: { inputs: {}, pdk: {} },
      workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    })

    expect(dependencies.pdkInventoryService.resolveBinding).not.toHaveBeenCalled()
    expect(dependencies.pdkInventoryService.bindInstallation).toHaveBeenCalledWith({
      installationId: 'pdk:ics55:managed:2.0.0',
      requirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
    })
    expect(dependencies.pdkInventoryService.validateWorkspace).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      requirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
    })
  })

  it('treats a blank Installation selection as no selection and requires a Binding', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue(null)

    await expect(
      prepareWorkspaceCreateBinding(dependencies, {
        commandId: 'create-1',
        projectId: 'proj_demo',
        projectRoot: '/projects/demo',
        targetDirectory: '/projects/demo/runs/workspace',
        pdkInstallationId: '   ',
        pdkRequirement: { familyId: 'ics55', manualConfig: null, version: null },
        workspaceBindings: { inputs: {}, pdk: {} },
        workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
      }),
    ).rejects.toThrow('Project PDK Requirement is unbound')
    expect(dependencies.pdkInventoryService.bindInstallation).not.toHaveBeenCalled()
  })

  it('resolves the portable MPC requirement instead of trusting presentation placeholders', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})

    const result = await prepareWorkspaceCreateBinding(dependencies, {
      commandId: 'create-1',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/runs/workspace',
      pdkRequirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
      workspaceBindings: {
        inputs: {},
        mpc: { template: {} },
        pdk: { root: '/renderer/pdk' },
      },
      workspaceSpec: {
        mpc: { resourceId: 'mpc:frame', version: '2.0.0', designId: 'gcd' },
        pdk: { familyId: 'ics55', mode: 'default' },
      },
    })

    expect(result.workspaceBindings.mpc).toEqual({
      template: { name: 'frame', minimum_area: 100 },
    })
    expect(result.projectMpc).toEqual({
      designIndex: 0,
      displayName: 'frame',
      resourceId: 'mpc:frame',
      root: '/mpcs/frame/2.0.0',
      version: '2.0.0',
    })
  })

  it.each([true, false])(
    'binds a root-level macro manifest when mpc_root is present: %s',
    async (explicitRoot) => {
      const { dependencies } = createDependencies()
      dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})
      const root = '/mpcs/mpc-user-kit/2.0.0'
      dependencies.resourceManagerService.readMpcSpec.mockResolvedValue({
        resource_id: 'mpc:mpc-user-kit',
        installed_version: '2.0.0',
        contract_version: 'mpc66_v1',
        ...(explicitRoot ? { mpc_root: root } : {}),
        spec_path: `${root}/macro.json.in`,
        spec: { rtl: { sources: ['rtl/MacroTop.sv'] } },
      })

      const result = await prepareWorkspaceCreateBinding(dependencies, {
        commandId: 'create-1',
        projectId: 'proj_demo',
        projectRoot: '/projects/demo',
        targetDirectory: '/projects/demo/runs/workspace',
        pdkRequirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
        workspaceBindings: {},
        workspaceSpec: {
          mpc: {
            resourceId: 'mpc:mpc-user-kit',
            version: '2.0.0',
            contractVersion: 'mpc66_v1',
            interfaceName: 'mpc66-v1',
            uid: 'my-uid',
            cellName: 'MacroTop',
          },
          pdk: { familyId: 'ics55', mode: 'default' },
        },
      })

      expect(result.projectMpc).toEqual({
        resourceId: 'mpc:mpc-user-kit',
        version: '2.0.0',
        displayName: 'mpc-user-kit',
        root,
        contractVersion: 'mpc66_v1',
        interfaceName: 'mpc66-v1',
        uid: 'my-uid',
        cellName: 'MacroTop',
      })
    },
  )

  it('rejects creation when the portable MPC requirement is not installed', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})
    dependencies.resourceManagerService.getResource.mockResolvedValue({
      installed_version: null,
      status: 'available',
    })

    await expect(
      prepareWorkspaceCreateBinding(dependencies, {
        commandId: 'create-1',
        projectId: 'proj_demo',
        projectRoot: '/projects/demo',
        targetDirectory: '/projects/demo/runs/workspace',
        pdkRequirement: { familyId: 'ics55', manualConfig: null, version: '2.0.0' },
        workspaceBindings: { inputs: {}, pdk: { root: '/renderer/pdk' } },
        workspaceSpec: {
          mpc: { resourceId: 'mpc:frame', version: '2.0.0', designId: 'gcd' },
          pdk: { familyId: 'ics55', mode: 'default' },
        },
      }),
    ).rejects.toThrow('Project MPC Requirement is unbound')
  })
})

describe('previewWorkspaceCreateBinding', () => {
  const requirement = { familyId: 'ics55', manualConfig: null, version: '2.0.0' }
  const createRequest = (overrides: Record<string, unknown> = {}) => ({
    commandId: 'create-1',
    projectId: 'proj_demo',
    projectRoot: '/projects/demo',
    targetDirectory: '/projects/demo/runs/workspace',
    pdkRequirement: requirement,
    workspaceBindings: { inputs: {}, mpc: { template: {} }, pdk: {} },
    workspaceSpec: {
      mpc: { resourceId: 'mpc:frame', version: '2.0.0', designId: 'gcd' },
      pdk: { familyId: 'ics55', mode: 'default' },
    },
    ...overrides,
  })

  it('defers the resolved Installation until ECC supplies the canonical Project identity', async () => {
    const { dependencies } = createDependencies()
    const request = createRequest({ projectMode: 'create', projectId: undefined })
    const inventory = dependencies.pdkInventoryService
    const plan = await prepareWorkspaceCreateBindingPlan(dependencies, request)
    expect(plan.deferredPdkBinding).toEqual({
      installationId: 'pdk:ics55:new',
      requirement,
    })
    expect(plan.request).toEqual(
      await previewWorkspaceCreateBinding(dependencies, request),
    )
    expect(plan.request).toEqual(
      await prepareWorkspaceCreateBinding(dependencies, request),
    )
    expect(plan.request.workspaceBindings).toMatchObject({
      pdk: { root: '/pdks/ics55' },
      mpc: { template: { name: 'frame' } },
    })
    expect(plan.request).not.toHaveProperty('pdkRequirement')
    expect(inventory.previewWorkspaceInstallation).toHaveBeenCalledWith({
      projectMode: 'create',
      projectRoot: request.projectRoot,
      requirement,
    })
    expect(inventory.resolveBinding).not.toHaveBeenCalled()
    expect(inventory.bindInstallation).not.toHaveBeenCalled()
    expect(inventory.validateWorkspace).not.toHaveBeenCalled()

    const discoverProject = vi.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({
      projectId: 'proj_demo_ecc',
      projectRoot: '/canonical/demo',
    })
    const commit = () =>
      commitDeferredWorkspacePdkBinding(
        { eccRuntimeService: { discoverProject }, pdkInventoryService: inventory },
        plan.deferredPdkBinding!,
        request.targetDirectory,
      )
    await expect(commit()).rejects.toThrow('Could not discover')
    expect(inventory.bindInstallation).not.toHaveBeenCalled()
    await commit()
    expect(discoverProject).toHaveBeenCalledWith(request.targetDirectory)
    expect(inventory.bindInstallation).toHaveBeenCalledExactlyOnceWith(
      {
        projectId: 'proj_demo_ecc',
        projectRoot: '/canonical/demo',
        installationId: 'pdk:ics55:new',
        requirement,
      },
      { preserveDifferentBinding: true },
    )
  })

  it('does not read a new Project manifest for an omitted Requirement', async () => {
    const { dependencies } = createDependencies()
    const request = createRequest({
      projectMode: 'create',
      projectId: undefined,
      pdkRequirement: undefined,
    })
    const readManifest = dependencies.projectManagementReadService.readManifest
    readManifest.mockRejectedValue(new Error('ENOENT'))
    const error = 'PDK Requirement is required for backend workspace creation'
    await expect(
      prepareWorkspaceCreateBindingPlan(dependencies, request),
    ).rejects.toThrow(error)
    await expect(previewWorkspaceCreateBinding(dependencies, request)).rejects.toThrow(
      error,
    )
    expect(readManifest).not.toHaveBeenCalled()
    await expect(
      prepareWorkspaceCreateBindingPlan(
        dependencies,
        createRequest({ pdkRequirement: undefined }),
      ),
    ).rejects.toThrow('ENOENT')
  })

  it('binds immediately if create mode already has a Project ID', async () => {
    const { dependencies } = createDependencies()
    const request = createRequest({
      projectMode: 'create',
      pdkInstallationId: 'pdk:ics55:new',
    })
    const plan = await prepareWorkspaceCreateBindingPlan(dependencies, request)
    expect(plan.deferredPdkBinding).toBeUndefined()
    expect(dependencies.pdkInventoryService.bindInstallation).toHaveBeenCalledOnce()
    expect(
      dependencies.pdkInventoryService.previewWorkspaceInstallation,
    ).not.toHaveBeenCalled()
  })

  it('produces the create request without binding the PDK', async () => {
    const { dependencies: preview } = createDependencies()
    const request = createRequest({ pdkInstallationId: 'pdk:ics55:new' })

    const previewed = await previewWorkspaceCreateBinding(preview, request)

    expect(preview.pdkInventoryService.previewWorkspaceInstallation).toHaveBeenCalledWith(
      {
        installationId: 'pdk:ics55:new',
        projectId: 'proj_demo',
        projectRoot: '/projects/demo',
        requirement,
      },
    )
    expect(preview.pdkInventoryService.bindInstallation).not.toHaveBeenCalled()
    expect(preview.pdkInventoryService.resolveBinding).not.toHaveBeenCalled()
    expect(preview.pdkInventoryService.validateWorkspace).not.toHaveBeenCalled()
    expect(previewed).toEqual(await prepareWorkspaceCreateBinding(preview, request))
  })

  it('canonicalizes an ICS55 alias before creation and checks both version fields before binding', async () => {
    const { dependencies } = createDependencies()
    const preview = dependencies
    const input = createRequest({
      pdkRequirement: { ...requirement, familyId: 'ICsprout55-PDK' },
    })
    const result = await previewWorkspaceCreateBinding(preview, input)
    expect(result.workspaceSpec.pdk).toMatchObject({
      familyId: 'ics55',
      version: '2.0.0',
    })
    expect(preview.pdkInventoryService.previewWorkspaceInstallation).toHaveBeenCalledWith(
      expect.objectContaining({ requirement }),
    )
    for (const field of ['workspaceSpec', 'workspaceBindings']) {
      const invalid = { ...input, [field]: { pdk: { version: 'incompatible' } } }
      await expect(prepareWorkspaceCreateBinding(dependencies, invalid)).rejects.toThrow(
        /ICS55 9T/,
      )
    }
    expect(dependencies.pdkInventoryService.resolveBinding).not.toHaveBeenCalled()
    expect(dependencies.pdkInventoryService.bindInstallation).not.toHaveBeenCalled()
  })

  it('fails with the error creation stops with', async () => {
    const { dependencies } = createDependencies()
    const request = createRequest({ pdkInstallationId: 'pdk:ics55:new' })

    const withoutRequirement = createRequest({ pdkRequirement: undefined })
    await expect(
      previewWorkspaceCreateBinding(dependencies, withoutRequirement),
    ).rejects.toThrow('PDK Requirement is required for backend workspace creation')
    await expect(
      prepareWorkspaceCreateBinding(dependencies, withoutRequirement),
    ).rejects.toThrow('PDK Requirement is required for backend workspace creation')

    dependencies.pdkInventoryService.previewWorkspaceInstallation.mockRejectedValueOnce(
      new Error('Manual PDK Configuration is required'),
    )
    await expect(previewWorkspaceCreateBinding(dependencies, request)).rejects.toThrow(
      'Manual PDK Configuration is required',
    )

    dependencies.resourceManagerService.getResource.mockResolvedValue({
      installed_version: null,
      status: 'available',
    })
    await expect(previewWorkspaceCreateBinding(dependencies, request)).rejects.toThrow(
      'Project MPC Requirement is unbound',
    )
    await expect(prepareWorkspaceCreateBinding(dependencies, request)).rejects.toThrow(
      'Project MPC Requirement is unbound',
    )
  })
})

describe('manual external PDK resources', () => {
  const manualSpec = (paths: string[]) => ({
    pdk: {
      familyId: 'ics55',
      mode: 'manual',
      files: [
        { fileId: 'tech', role: 'tech' },
        ...paths.map((_, index) => ({ fileId: `lef-${index + 1}`, role: 'lef' })),
        { fileId: 'liberty-1', role: 'liberty' },
      ],
    },
  })

  it('binds mixed relative and absolute manual cell LEF entries', async () => {
    const { dependencies } = createDependencies()
    dependencies.pdkInventoryService.resolveBinding.mockResolvedValue({})
    const requirement = {
      familyId: 'ics55',
      version: null,
      manualConfig: {
        techLef: 'prtech/tech.lef',
        cellLefs: ['IP/STD_cell/lef/std.lef', '/macros/sram/sram.lef'],
        liberty: ['IP/STD_cell/lib/std.lib'],
      },
    }

    const prepared = await prepareWorkspaceCreateBinding(dependencies, {
      commandId: 'create-mixed',
      projectId: 'proj_demo',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/runs/workspace',
      pdkRequirement: requirement,
      workspaceBindings: { inputs: {}, pdk: {} },
      workspaceSpec: manualSpec(requirement.manualConfig.cellLefs),
    })

    // Node resolve() passes absolute entries through untouched, so external
    // macro LEFs bind to their own absolute path.
    expect(prepared.workspaceBindings.pdk).toMatchObject({
      files: {
        tech: '/pdks/ics55/prtech/tech.lef',
        'lef-1': '/pdks/ics55/IP/STD_cell/lef/std.lef',
        'lef-2': '/macros/sram/sram.lef',
        'liberty-1': '/pdks/ics55/IP/STD_cell/lib/std.lib',
      },
      root: '/pdks/ics55',
    })
  })
})
