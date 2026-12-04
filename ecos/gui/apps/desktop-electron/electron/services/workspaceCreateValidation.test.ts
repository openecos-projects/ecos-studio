import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { PdkInventoryService } from './pdkInventoryService'
import { validateWorkspaceCreate } from './workspaceCreateValidation'
import { bindNewProjectPdk, prepareWorkspaceCreateBinding } from './workspacePdkBindings'

const CHECKED = { availability: 'checked' as const, issues: [] }

function dependencies() {
  return {
    eccRuntimeService: { validateWorkspaceCreate: vi.fn().mockResolvedValue(CHECKED) },
    pdkInventoryService: {
      previewWorkspaceInstallation: vi.fn().mockResolvedValue({ root: '/pdks/ics55' }),
    },
  }
}

const request = {
  pdkInstallationId: 'pdk:ics55:new',
  pdkRequirement: { familyId: 'ics55', manualConfig: null, version: null },
  projectId: 'proj_demo',
  projectMode: 'select',
  projectRoot: '/projects/demo',
  targetDirectory: '/projects/demo/ws_1',
  workspaceBindings: { inputs: {} },
  workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
}

describe('Workspace creation validation request', () => {
  it('checks the request with its PDK root resolved read-only', async () => {
    const services = dependencies()

    await expect(validateWorkspaceCreate(services, request)).resolves.toEqual(CHECKED)

    expect(services.eccRuntimeService.validateWorkspaceCreate).toHaveBeenCalledWith({
      projectId: 'proj_demo',
      projectMode: 'select',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/ws_1',
      workspaceBindings: { inputs: {}, pdk: { root: '/pdks/ics55' } },
      workspaceSpec: { pdk: { familyId: 'ics55', mode: 'default' } },
    })
  })

  it('checks a new Project too', async () => {
    const services = dependencies()

    await validateWorkspaceCreate(services, { ...request, projectMode: 'create' })

    expect(services.eccRuntimeService.validateWorkspaceCreate).toHaveBeenCalledWith(
      expect.objectContaining({ projectMode: 'create' }),
    )
  })

  it('reports why creation would reject the PDK selection without running ECC', async () => {
    const services = dependencies()
    services.pdkInventoryService.previewWorkspaceInstallation.mockRejectedValueOnce(
      new Error('PDK Installation is not eligible for Binding'),
    )

    await expect(validateWorkspaceCreate(services, request)).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'PDK Installation is not eligible for Binding',
    })
    expect(services.eccRuntimeService.validateWorkspaceCreate).not.toHaveBeenCalled()
  })

  it('does not run ECC for a derived Workspace or a Project-root target', async () => {
    const services = dependencies()

    await expect(
      validateWorkspaceCreate(services, {
        ...request,
        deriveFrom: { workspaceId: 'ws_0' },
      }),
    ).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'Derived Workspaces are checked when they are created.',
    })
    await expect(
      validateWorkspaceCreate(services, {
        ...request,
        targetDirectory: '/projects/demo/',
      }),
    ).resolves.toEqual({
      availability: 'unavailable',
      issues: [],
      reason: 'A Workspace that is its own Project is checked when it is created.',
    })
    expect(services.eccRuntimeService.validateWorkspaceCreate).not.toHaveBeenCalled()
    expect(
      services.pdkInventoryService.previewWorkspaceInstallation,
    ).not.toHaveBeenCalled()
  })

  it.each([
    ['a missing request', undefined],
    ['a relative target', { ...request, targetDirectory: 'ws_1' }],
    ['a relative Project root', { ...request, projectRoot: 'demo' }],
    ['a missing Project root', { ...request, projectRoot: undefined }],
    ['a non-object spec', { ...request, workspaceSpec: [] }],
    ['a non-string Project ID', { ...request, projectId: 7 }],
    ['an unknown Project mode', { ...request, projectMode: 'replace' }],
    ['non-object bindings', { ...request, workspaceBindings: 'pdk' }],
    ['a non-object ecc.toml PDK config', { ...request, eccPdkConfig: [] }],
  ])('rejects %s', async (_name, value) => {
    const services = dependencies()

    await expect(validateWorkspaceCreate(services, value)).rejects.toThrow(
      'Invalid Workspace creation validation request',
    )
    expect(services.eccRuntimeService.validateWorkspaceCreate).not.toHaveBeenCalled()
  })

  it('resolves a new Project PDK before ECC assigns its Project ID', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-create-validation-'))
    try {
      const pdkRoot = join(root, 'ics55')
      await mkdir(pdkRoot)
      await writeFile(join(pdkRoot, 'VERSION'), 'ics55-v1')
      const inventory = new PdkInventoryService({
        inventoryPath: join(root, 'pdk-inventory.json'),
        managedRoot: join(root, 'managed-pdks'),
        verifyIcs55Root: async () => ({
          techLef: join(pdkRoot, 'tech.lef'),
          cellLefs: [join(pdkRoot, 'cells.lef')],
          liberty: [join(pdkRoot, 'cells.lib')],
        }),
      })
      const installation = await inventory.importInstallation({
        displayName: 'ICS55',
        familyId: 'ics55',
        root: pdkRoot,
      })
      // The wizard sends no Project ID for a new Project: `ecc init` creates it.
      const { projectId: _projectId, ...newProject } = {
        ...request,
        pdkInstallationId: installation.id,
        projectMode: 'create' as const,
        projectRoot: join(root, 'new-project'),
        targetDirectory: join(root, 'new-project', 'ws_1'),
      }
      const services = {
        eccRuntimeService: {
          validateWorkspaceCreate: vi.fn().mockResolvedValue(CHECKED),
        },
        pdkInventoryService: inventory,
      }

      await expect(validateWorkspaceCreate(services, newProject)).resolves.toEqual(
        CHECKED,
      )
      await expect(inventory.listBindings()).resolves.toEqual([])
      expect(services.eccRuntimeService.validateWorkspaceCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          workspaceBindings: { inputs: {}, pdk: { root: pdkRoot } },
        }),
      )
      const prepared = await prepareWorkspaceCreateBinding(
        { pdkInventoryService: inventory },
        {
          ...newProject,
          commandId: 'create-1',
        },
      )
      expect(prepared.pdkInstallationId).toBe(installation.id)
      await expect(inventory.listBindings()).resolves.toEqual([])

      const projectId = 'proj_demo_0123456789'
      await mkdir(newProject.projectRoot)
      await writeFile(
        join(newProject.projectRoot, 'project.json'),
        JSON.stringify({
          schema_version: 1,
          project_id: projectId,
          name: 'demo',
          design_name: 'gcd',
          root_path: newProject.projectRoot,
          base_design: {},
          objectives: {},
          workspaces: [],
        }),
      )
      await bindNewProjectPdk(services, newProject.projectRoot, {
        installationId: prepared.pdkInstallationId!,
        requirement: prepared.pdkRequirement!,
      })
      await expect(inventory.listBindings()).resolves.toEqual([
        {
          installationId: installation.id,
          projectId,
          projectRoot: newProject.projectRoot,
        },
      ])
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })

  it('reads the stored Requirement from project.json without migrating the Project', async () => {
    const root = await mkdtemp(join(tmpdir(), 'ecos-create-validation-'))
    try {
      const stored = { familyId: 'ics55', manualConfig: null, version: 'ics55-v1' }
      const projectRoot = join(root, 'project')
      const legacyRoot = join(root, 'legacy')
      await mkdir(projectRoot)
      await writeFile(
        join(projectRoot, 'project.json'),
        JSON.stringify({
          schema_version: 1,
          project_id: 'proj_demo',
          name: 'demo',
          design_name: 'gcd',
          root_path: projectRoot,
          base_design: { pdk_requirement: stored },
          objectives: {},
          workspaces: [],
        }),
      )
      // A legacy layout: no project.json, so the Project management reader
      // would migrate it with ECC.
      await mkdir(join(legacyRoot, 'runs'), { recursive: true })
      const services = {
        ...dependencies(),
        projectManagementReadService: { readManifest: vi.fn() },
      }
      const { pdkRequirement: _pdkRequirement, ...withoutRequirement } = request

      await validateWorkspaceCreate(services, {
        ...withoutRequirement,
        projectRoot,
        targetDirectory: join(projectRoot, 'ws_1'),
      })
      await expect(
        validateWorkspaceCreate(services, {
          ...withoutRequirement,
          projectRoot: legacyRoot,
          targetDirectory: join(legacyRoot, 'ws_1'),
        }),
      ).resolves.toEqual({
        availability: 'unavailable',
        issues: [],
        reason: 'PDK Requirement is required for backend workspace creation',
      })

      expect(
        services.pdkInventoryService.previewWorkspaceInstallation,
      ).toHaveBeenCalledTimes(1)
      expect(
        services.pdkInventoryService.previewWorkspaceInstallation,
      ).toHaveBeenCalledWith(expect.objectContaining({ requirement: stored }))
      expect(services.projectManagementReadService.readManifest).not.toHaveBeenCalled()
    } finally {
      await rm(root, { force: true, recursive: true })
    }
  })
})
