import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { PdkInstallationSnapshot } from '@ecos-studio/shared'
import { PdkInventoryService, selectDefaultIcs55Pdk } from './pdkInventoryService'
import { writeJsonAtomic } from './pdkInventoryMigration'

const tempDirectories: string[] = []

async function createTempDir(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'ecos-pdk-inventory-'))
  tempDirectories.push(directory)
  return directory
}

afterEach(async () => {
  await Promise.all(
    tempDirectories
      .splice(0)
      .map((directory) => rm(directory, { force: true, recursive: true })),
  )
})

describe('PdkInventoryService', () => {
  it('exposes ICS55 9T resources resolved by ECC', async () => {
    const version = 'ics55-v2'
    const root = await createTempDir()
    const pdkRoot = join(root, 'ics55')
    await mkdir(pdkRoot)
    await writeFile(join(pdkRoot, 'VERSION'), version)
    const defaults = {
      techLef: join(pdkRoot, 'tech.lef'),
      cellLefs: [join(pdkRoot, 'cells.lef')],
      liberty: [join(pdkRoot, 'cells.lib')],
    }
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      managedRoot: join(root, 'managed'),
      verifyIcs55Root: async (selectedRoot) => {
        expect(selectedRoot).toBe(pdkRoot)
        return defaults
      },
    })
    const installation = await service.importInstallation({
      displayName: 'ICS55',
      familyId: 'ics55',
      root: pdkRoot,
    })
    expect(installation).toMatchObject({
      readiness: 'ready',
      defaultResources: defaults,
      version,
    })
  })

  it('recognizes unmarked 9T views and honors an explicit VERSION before verification', async () => {
    const root = await createTempDir()
    const verifyIcs55Root = vi.fn(async () => ({
      techLef: 'tech.lef',
      cellLefs: [],
      liberty: [],
    }))
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root,
    })
    const commit = 'a'.repeat(40)
    await expect(service.inspectIcs55Root(root, commit)).resolves.toMatchObject({
      readiness: 'invalid',
      supportsEccDefaults: false,
    })
    expect(verifyIcs55Root).not.toHaveBeenCalled()

    await mkdir(join(root, 'IP', 'STD_cell', 'ICsprout55_SC9T_BASIC_SVT'), {
      recursive: true,
    })
    for (const release of [commit, 'v2-2026.10.28-r1']) {
      await expect(service.inspectIcs55Root(root, release)).resolves.toMatchObject({
        readiness: 'ready',
        dataVersion: 'ics55-v2',
      })
    }
    const installation = await service.importInstallation({
      familyId: 'ics55',
      displayName: 'ICS55',
      root,
    })
    expect(installation).toMatchObject({ readiness: 'ready', version: 'ics55-v2' })
    expect(verifyIcs55Root).toHaveBeenCalledTimes(3)
    await writeFile(join(root, 'VERSION'), 'unrecognized-pdk\n')
    await expect(service.listInstallations()).resolves.toMatchObject([
      { readiness: 'invalid', supportsEccDefaults: false },
    ])
    await expect(
      service.bindInstallation({
        installationId: installation.id,
        projectId: 'gcd',
        projectRoot: join(root, 'project'),
        requirement: { familyId: 'ics55', version: null, manualConfig: null },
      }),
    ).rejects.toThrow('not eligible for Binding')
    expect(verifyIcs55Root).toHaveBeenCalledTimes(3)
  })

  it('does not bind an unsupported release even when the local data is 9T', async () => {
    const root = await createTempDir()
    await writeFile(join(root, 'VERSION'), 'ics55-v2\n')
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root: async () => ({ techLef: 'tech.lef', cellLefs: [], liberty: [] }),
    })
    await expect(
      service.importInstallation({
        familyId: 'ics55',
        displayName: 'ICS55',
        root,
        version: '0.9.0',
      }),
    ).resolves.toMatchObject({ readiness: 'invalid', supportsEccDefaults: false })
    await expect(
      service.resolveBinding({
        projectId: 'gcd',
        projectRoot: join(root, 'project'),
        requirement: { familyId: 'ics55', version: null, manualConfig: null },
      }),
    ).resolves.toBeNull()
  })

  it('verifies ICS55 aliases and preserves the selected package when binding the canonical family', async () => {
    const root = await createTempDir()
    const version = 'a'.repeat(40)
    const verifyIcs55Root = vi.fn(async () => ({
      techLef: 'tech.lef',
      cellLefs: ['cells.lef'],
      liberty: ['cells.lib'],
    }))
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root,
    })
    await writeFile(join(root, 'VERSION'), 'ics55-v2\n')
    const installation = await service.importInstallation({
      root,
      version,
      familyId: 'ICsprout55-PDK',
      displayName: 'Mainline',
    })
    expect(installation).toMatchObject({ familyId: 'ics55', version, readiness: 'ready' })
    expect(verifyIcs55Root).toHaveBeenCalledOnce()
    const project = { projectId: 'demo', projectRoot: join(root, 'demo') }
    for (const familyId of [
      'ICS55',
      'ics-55',
      'ics_55',
      'ics55-9t',
      'icsprout55',
      'ics55',
    ]) {
      const request = {
        ...project,
        requirement: { familyId, version, manualConfig: null },
      }
      await expect(service.resolveBinding(request)).resolves.toMatchObject({
        installationId: installation.id,
      })
      await expect(service.validateWorkspace(request)).resolves.toMatchObject({
        familyId: 'ics55',
        readiness: 'ready',
        version,
      })
    }
    await expect(
      service.resolveBinding({
        ...project,
        requirement: { familyId: 'ICS55', version: '2.0.0', manualConfig: null },
      }),
    ).resolves.toBeNull()
  })

  it('rejects incompatible persisted ICS55 aliases even for manual bindings, while keeping them removable', async () => {
    const root = await createTempDir()
    const inventoryPath = join(root, 'inventory.json')
    const id = 'pdk:ICS55:local:example'
    const project = { projectId: 'demo', projectRoot: root }
    const manualConfig = {
      techLef: 'tech.lef',
      cellLefs: ['cells.lef'],
      liberty: ['cells.lib'],
    }
    for (const file of [
      manualConfig.techLef,
      ...manualConfig.cellLefs,
      ...manualConfig.liberty,
    ]) {
      await writeFile(join(root, file), 'fixture')
    }
    await writeFile(join(root, 'VERSION'), 'incompatible\n')
    const requirement = { familyId: 'ICS55', version: null, manualConfig }
    await writeJsonAtomic(inventoryPath, {
      schemaVersion: 1,
      installations: [
        {
          id,
          root,
          familyId: 'ICS55',
          displayName: 'Local',
          ownership: 'imported',
          version: null,
          registrySha256: null,
        },
      ],
      bindings: [{ ...project, requirement, installationId: id }],
    })
    const verifyIcs55Root = vi.fn()
    const service = new PdkInventoryService({ inventoryPath, verifyIcs55Root })
    await expect(service.listInstallations()).resolves.toMatchObject([
      { id, familyId: 'ics55', readiness: 'invalid', supportsEccDefaults: false },
    ])
    await expect(service.validateWorkspace({ ...project, requirement })).rejects.toThrow(
      'Expected ics55-v2',
    )
    await expect(
      service.bindInstallation({ ...project, requirement, installationId: id }),
    ).rejects.toThrow('not eligible')
    expect(verifyIcs55Root).not.toHaveBeenCalled()
    await expect(service.removeInstallation(id)).resolves.toEqual({
      unboundProjectIds: ['demo'],
    })
    expect(await readFile(join(root, 'VERSION'), 'utf8')).toBe('incompatible\n')
  })

  it('keeps distinct vendor PDK names and their release numbering untouched', async () => {
    const root = await createTempDir()
    const verifyIcs55Root = vi.fn()
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'inventory.json'),
      verifyIcs55Root,
    })
    for (const familyId of ['Vendor-ICS55', 'ics55-custom', 'icsprout550']) {
      const path = join(root, familyId)
      await mkdir(path)
      await expect(
        service.importInstallation({
          root: path,
          familyId,
          displayName: familyId,
          version: '1.2.3',
        }),
      ).resolves.toMatchObject({
        familyId,
        version: '1.2.3',
        readiness: 'unverified',
      })
    }
    expect(verifyIcs55Root).not.toHaveBeenCalled()
  })

  it('represents a real directory and its symlink as one stable Installation', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'local', 'ics55')
    const pdkLink = join(root, 'local', 'ics55-link')
    await mkdir(pdkRoot, { recursive: true })
    await symlink(pdkRoot, pdkLink)
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })

    const imported = await service.importInstallation({
      displayName: 'ICS55',
      familyId: 'ics55',
      root: pdkLink,
    })
    const duplicate = await service.importInstallation({
      displayName: 'ICS55',
      familyId: 'ics55',
      root: pdkRoot,
    })

    expect(duplicate.id).toBe(imported.id)
    await expect(service.listInstallations()).resolves.toEqual([
      expect.objectContaining({
        id: imported.id,
        readiness: 'invalid',
        root: pdkRoot,
      }),
    ])
  })

  it('binds one matching Unverified Installation before the Project directory exists', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    await mkdir(pdkRoot, { recursive: true })
    const service = new PdkInventoryService({
      inventoryPath,
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toMatchObject({ installationId: installation.id })
    await expect(
      new PdkInventoryService({
        inventoryPath,
        managedRoot: join(root, 'managed-pdks'),
      }).resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toMatchObject({ installationId: installation.id })
    await expect(
      service.bindInstallation({
        installationId: installation.id,
        requirement: {
          familyId: 'other-pdk',
          version: null,
          manualConfig: null,
        },
        projectId: 'proj_other',
        projectRoot: join(root, 'other-project'),
      }),
    ).rejects.toThrow('does not satisfy the Project Requirement')
    await expect(
      service.bindInstallation({
        installationId: installation.id,
        requirement: {
          familyId: 'vendor-pdk',
          version: '2.0',
          manualConfig: null,
        },
        projectId: 'proj_wrong_version',
        projectRoot: join(root, 'wrong-version-project'),
      }),
    ).rejects.toThrow('does not satisfy the Project Requirement')
  })

  it('uses one Binding for a Project real path and symlink', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    const projectLink = join(root, 'project-link')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    await symlink(projectRoot, projectLink)
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    const request = {
      projectId: 'proj_demo',
      requirement: {
        familyId: 'vendor-pdk',
        version: null,
        manualConfig: null,
      },
    }

    await expect(
      service.resolveBinding({ ...request, projectRoot: projectLink }),
    ).resolves.toMatchObject({
      installationId: installation.id,
      projectRoot,
    })
    await expect(
      service.resolveBinding({ ...request, projectRoot }),
    ).resolves.toMatchObject({ installationId: installation.id })
    const inventory = JSON.parse(
      await readFile(join(root, 'state', 'pdk-inventory.json'), 'utf8'),
    ) as { bindings: unknown[] }
    expect(inventory.bindings).toHaveLength(1)
  })

  it('rejects Manual PDK Configuration paths outside the bound Installation', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(pdkRoot, { recursive: true })
    await mkdir(projectRoot, { recursive: true })
    await writeFile(join(pdkRoot, 'tech.lef'), 'VERSION 5.8 ;\n')
    await writeFile(join(pdkRoot, 'cells.lef'), 'VERSION 5.8 ;\n')
    await writeFile(join(pdkRoot, 'typ.lib'), 'library(test) {}\n')
    await writeFile(join(root, 'outside.lib'), 'library(test) {}\n')
    await symlink(join(root, 'outside.lib'), join(pdkRoot, 'escaped.lib'))
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: {
        familyId: 'vendor-pdk',
        manualConfig: null,
        version: null,
      },
    })

    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef'],
            liberty: ['../outside.lib'],
          },
        },
      }),
    ).rejects.toThrow('outside the PDK root')
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef'],
            liberty: ['typ.lib'],
          },
        },
      }),
    ).resolves.toMatchObject({ readiness: 'unverified' })
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: join(pdkRoot, 'tech.lef'),
            cellLefs: ['cells.lef'],
            liberty: ['typ.lib'],
          },
        },
      }),
    ).resolves.toMatchObject({ readiness: expect.any(String) })
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          // Absolute entries declare external resources (macro LEF/lib
          // pools outside the installation root); existence is the contract.
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef', join(root, 'outside.lib')],
            liberty: ['typ.lib'],
          },
        },
      }),
    ).resolves.toMatchObject({ readiness: expect.any(String) })
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef'],
            liberty: [join(root, 'missing.lib')],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['.'],
            liberty: ['typ.lib'],
          },
        },
      }),
    ).rejects.toThrow('is not a file')
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef'],
            liberty: ['missing.lib'],
          },
        },
      }),
    ).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: {
            techLef: 'tech.lef',
            cellLefs: ['cells.lef'],
            liberty: ['escaped.lib'],
          },
        },
      }),
    ).rejects.toThrow('outside the PDK root')
    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          version: null,
          manualConfig: { techLef: 'tech.lef', cellLefs: [], liberty: [] },
        },
      }),
    ).rejects.toThrow('incomplete')
  })

  it('preserves an existing Missing Binding and leaves multiple matches Unbound', async () => {
    const root = await createTempDir()
    const firstRoot = join(root, 'vendor-first')
    const secondRoot = join(root, 'vendor-second')
    const thirdRoot = join(root, 'vendor-third')
    await Promise.all(
      [firstRoot, secondRoot, thirdRoot].map((path) => mkdir(path, { recursive: true })),
    )
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    const first = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: firstRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_existing',
      projectRoot: join(root, 'existing-project'),
      requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
    })
    await rm(firstRoot, { recursive: true })
    await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: secondRoot,
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_existing',
        projectRoot: join(root, 'existing-project'),
        requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
      }),
    ).resolves.toMatchObject({ installationId: first.id })

    await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: thirdRoot,
    })
    await expect(
      service.resolveBinding({
        projectId: 'proj_multiple',
        projectRoot: join(root, 'multiple-project'),
        requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
      }),
    ).resolves.toBeNull()
  })

  it('syncs the stored Requirement when drift still satisfies the bound Installation', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const service = new PdkInventoryService({
      inventoryPath,
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
      version: '2.0',
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: { familyId: 'vendor-pdk', version: '2.0', manualConfig: null },
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
      }),
    ).resolves.toMatchObject({ installationId: installation.id })

    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8')) as {
      bindings: Array<{ installationId: string; requirement: { version: string | null } }>
    }
    expect(inventory.bindings).toEqual([
      expect.objectContaining({
        installationId: installation.id,
        requirement: expect.objectContaining({ version: null }),
      }),
    ])
  })

  it('rebinds a uniquely matching Installation when drift disqualifies the bound one', async () => {
    const root = await createTempDir()
    const importedRoot = join(root, 'vendor-imported')
    const projectRoot = join(root, 'project')
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const managedRoot = join(root, 'managed-pdks')
    await mkdir(importedRoot)
    await mkdir(projectRoot)
    await mkdir(join(managedRoot, 'vendor-pdk', '2.0'), { recursive: true })
    const service = new PdkInventoryService({ inventoryPath, managedRoot })
    await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: importedRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
    })
    const managed = await service.registerManagedInstallation({
      id: 'pdk:vendor-pdk:managed:2.0',
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: join(managedRoot, 'vendor-pdk', '2.0'),
      version: '2.0',
      registrySha256: 'managed-sha',
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: { familyId: 'vendor-pdk', version: '2.0', manualConfig: null },
      }),
    ).resolves.toMatchObject({ installationId: managed.id })

    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8')) as {
      bindings: Array<{ installationId: string | null }>
    }
    expect(inventory.bindings).toEqual([
      expect.objectContaining({ installationId: managed.id }),
    ])
  })

  it('keeps the stale Binding when a drifted Requirement has no match', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const service = new PdkInventoryService({
      inventoryPath,
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: { familyId: 'vendor-pdk', version: '9.9', manualConfig: null },
      }),
    ).resolves.toBeNull()

    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8')) as {
      bindings: Array<{ installationId: string | null }>
    }
    expect(inventory.bindings).toEqual([
      expect.objectContaining({ installationId: installation.id }),
    ])
  })

  it('keeps the stale Binding when a drifted Requirement matches multiple Installations', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const firstMatchRoot = join(root, 'vendor-first')
    const secondMatchRoot = join(root, 'vendor-second')
    const projectRoot = join(root, 'project')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    await mkdir(firstMatchRoot)
    await mkdir(secondMatchRoot)
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const service = new PdkInventoryService({
      inventoryPath,
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
    })
    await service.importInstallation({
      displayName: 'Vendor PDK First',
      familyId: 'vendor-pdk',
      root: firstMatchRoot,
      version: '2.0',
    })
    await service.importInstallation({
      displayName: 'Vendor PDK Second',
      familyId: 'vendor-pdk',
      root: secondMatchRoot,
      version: '2.0',
    })

    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: { familyId: 'vendor-pdk', version: '2.0', manualConfig: null },
      }),
    ).resolves.toBeNull()

    const inventory = JSON.parse(await readFile(inventoryPath, 'utf8')) as {
      bindings: Array<{ installationId: string | null }>
    }
    expect(inventory.bindings).toEqual([
      expect.objectContaining({ installationId: installation.id }),
    ])
  })

  it('describes the bound and required versions when validation mismatches', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: { familyId: 'vendor-pdk', version: null, manualConfig: null },
    })

    await expect(
      service.validateWorkspace({
        projectId: 'proj_demo',
        projectRoot,
        requirement: { familyId: 'vendor-pdk', version: '1.2.3', manualConfig: null },
      }),
    ).rejects.toThrow('installation: vendor-pdk@unknown, required: vendor-pdk@1.2.3')
  })

  it('locates a Missing Installation without changing its identity or Binding', async () => {
    const root = await createTempDir()
    const oldRoot = join(root, 'old-pdk')
    const newRoot = join(root, 'new-pdk')
    const incompatibleRoot = join(root, 'incompatible-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(oldRoot, { recursive: true })
    await mkdir(projectRoot, { recursive: true })
    await mkdir(newRoot)
    await mkdir(incompatibleRoot)
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: oldRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: {
        familyId: 'vendor-pdk',
        manualConfig: null,
        version: null,
      },
    })
    await service.importInstallation({
      displayName: 'Other PDK',
      familyId: 'other-pdk',
      root: incompatibleRoot,
    })
    await expect(
      service.locateInstallation({ installationId: installation.id, root: newRoot }),
    ).rejects.toThrow('Only a Missing')
    await rm(oldRoot, { recursive: true })
    await expect(
      service.locateInstallation({
        installationId: installation.id,
        root: incompatibleRoot,
      }),
    ).rejects.toThrow('does not match Family and version')

    await expect(
      service.locateInstallation({ installationId: installation.id, root: newRoot }),
    ).resolves.toMatchObject({
      id: installation.id,
      readiness: 'unverified',
      root: newRoot,
    })
    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toMatchObject({ installationId: installation.id })
  })

  it('removes an Imported Installation and its Bindings without deleting content', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    const replacementRoot = join(root, 'vendor-pdk-replacement')
    const otherRoot = join(root, 'other-pdk')
    await mkdir(pdkRoot, { recursive: true })
    await mkdir(projectRoot, { recursive: true })
    await mkdir(replacementRoot, { recursive: true })
    await mkdir(otherRoot, { recursive: true })
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    const installation = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: pdkRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_demo',
      projectRoot,
      requirement: {
        familyId: 'vendor-pdk',
        manualConfig: null,
        version: null,
      },
    })
    const replacement = await service.importInstallation({
      displayName: 'Replacement Vendor PDK',
      familyId: 'vendor-pdk',
      root: replacementRoot,
    })
    const other = await service.importInstallation({
      displayName: 'Other PDK',
      familyId: 'other-pdk',
      root: otherRoot,
    })

    await expect(service.removeInstallation(installation.id)).resolves.toEqual({
      unboundProjectIds: ['proj_demo'],
    })
    await expect(stat(pdkRoot)).resolves.toMatchObject({})
    await expect(service.listInstallations()).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: replacement.id }),
        expect.objectContaining({ id: other.id }),
      ]),
    )
    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toBeNull()
    const restarted = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    await expect(
      restarted.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toBeNull()
    await expect(
      restarted.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'other-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toMatchObject({ installationId: other.id })
    await service.bindInstallation({
      installationId: replacement.id,
      projectId: 'proj_demo',
      projectRoot,
      requirement: {
        familyId: 'vendor-pdk',
        manualConfig: null,
        version: null,
      },
    })
    await expect(
      service.resolveBinding({
        projectId: 'proj_demo',
        projectRoot,
        requirement: {
          familyId: 'vendor-pdk',
          manualConfig: null,
          version: null,
        },
      }),
    ).resolves.toMatchObject({ installationId: replacement.id })
  })

  it('migrates and deduplicates legacy PDK records once', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const pdkLink = join(root, 'vendor-pdk-link')
    const projectRoot = join(root, 'demo-project')
    const legacyManifestPath = join(root, 'state', 'manifest.json')
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    await mkdir(pdkRoot)
    await mkdir(projectRoot)
    await writeFile(
      join(projectRoot, 'project.json'),
      JSON.stringify({ project_id: 'proj_custom_identity' }),
    )
    await symlink(pdkRoot, pdkLink)
    await mkdir(join(root, 'state'))
    const entry = {
      type: 'pdk',
      id: 'vendor-pdk',
      name: 'Vendor PDK',
      pdk_id: 'vendor-pdk',
      version: '',
      path: pdkLink,
      canonical_path: pdkLink,
      managed: false,
    }
    await writeFile(
      legacyManifestPath,
      JSON.stringify({
        schema_version: 3,
        installed: {
          'pdk:vendor-pdk:local:first': entry,
          'pdk:vendor-pdk:local:duplicate': { ...entry, path: pdkRoot },
          'tool:yosys': { type: 'tool', name: 'yosys' },
        },
        pdk_references: [
          {
            project_path: projectRoot,
            pdk_root: pdkLink,
            resource_id: 'pdk:vendor-pdk:local:duplicate',
          },
        ],
      }),
    )
    const service = new PdkInventoryService({
      inventoryPath,
      legacyManifestPath,
      managedRoot: join(root, 'managed-pdks'),
    })

    const first = await service.listInstallations()
    const second = await new PdkInventoryService({
      inventoryPath,
      legacyManifestPath,
      managedRoot: join(root, 'managed-pdks'),
    }).listInstallations()

    expect(first).toHaveLength(1)
    expect(second).toEqual(first)
    const migrated = JSON.parse(await readFile(inventoryPath, 'utf8')) as {
      bindings: Array<{ installationId: string; projectId: string }>
      installations: Array<{ id: string; root: string }>
    }
    expect(migrated.installations[0]).toEqual({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      id: 'pdk:vendor-pdk:local:first',
      ownership: 'imported',
      registrySha256: null,
      root: pdkRoot,
      version: null,
    })
    expect(migrated.bindings[0]?.installationId).toBe('pdk:vendor-pdk:local:first')
    expect(migrated.bindings[0]?.projectId).toBe('proj_custom_identity')
    const legacy = JSON.parse(await readFile(legacyManifestPath, 'utf8')) as {
      installed: Record<string, unknown>
      pdk_references: unknown[]
    }
    expect(Object.keys(legacy.installed)).toEqual(['tool:yosys'])
    expect(legacy.pdk_references).toEqual([])
  })

  it('resumes legacy cleanup after Inventory was written', async () => {
    const root = await createTempDir()
    const pdkRoot = join(root, 'vendor-pdk')
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const legacyManifestPath = join(root, 'state', 'manifest.json')
    await mkdir(pdkRoot, { recursive: true })
    await mkdir(join(root, 'state'), { recursive: true })
    await writeFile(
      legacyManifestPath,
      JSON.stringify({
        schema_version: 3,
        installed: {
          'pdk:vendor-pdk:local:first': {
            type: 'pdk',
            pdk_id: 'vendor-pdk',
            canonical_path: pdkRoot,
            managed: false,
          },
        },
        pdk_references: [],
      }),
    )
    let writes = 0
    const interrupted = new PdkInventoryService({
      inventoryPath,
      legacyManifestPath,
      managedRoot: join(root, 'managed-pdks'),
      jsonWriter: async (path, value) => {
        writes += 1
        if (writes === 2) throw new Error('interrupted legacy cleanup')
        await writeJsonAtomic(path, value)
      },
    })

    await expect(interrupted.listInstallations()).rejects.toThrow(
      'interrupted legacy cleanup',
    )
    await expect(readFile(inventoryPath, 'utf8')).resolves.toContain(
      'pdk:vendor-pdk:local:first',
    )
    await expect(readFile(legacyManifestPath, 'utf8')).resolves.toContain(
      'pdk:vendor-pdk:local:first',
    )

    const resumed = new PdkInventoryService({
      inventoryPath,
      legacyManifestPath,
      managedRoot: join(root, 'managed-pdks'),
    })
    await expect(resumed.listInstallations()).resolves.toHaveLength(1)
    await expect(readFile(legacyManifestPath, 'utf8')).resolves.not.toContain(
      'pdk:vendor-pdk:local:first',
    )
  })

  it('serializes listing with import, Locate, removal, and Binding updates', async () => {
    const root = await createTempDir()
    const movingRoot = join(root, 'moving-old')
    const movedRoot = join(root, 'moving-new')
    const removableRoot = join(root, 'removable')
    const addedRoot = join(root, 'added')
    await Promise.all(
      [movingRoot, movedRoot, removableRoot, addedRoot].map((path) =>
        mkdir(path, { recursive: true }),
      ),
    )
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot: join(root, 'managed-pdks'),
    })
    const moving = await service.importInstallation({
      displayName: 'Moving PDK',
      familyId: 'moving-pdk',
      root: movingRoot,
    })
    const removable = await service.importInstallation({
      displayName: 'Removable PDK',
      familyId: 'removable-pdk',
      root: removableRoot,
    })
    await service.resolveBinding({
      projectId: 'proj_moving',
      projectRoot: join(root, 'moving-project'),
      requirement: { familyId: 'moving-pdk', version: null, manualConfig: null },
    })
    await rm(movingRoot, { recursive: true })

    await Promise.all([
      service.listInstallations(),
      service.importInstallation({
        displayName: 'Added PDK',
        familyId: 'added-pdk',
        root: addedRoot,
      }),
      service.locateInstallation({ installationId: moving.id, root: movedRoot }),
      service.removeInstallation(removable.id),
      service.resolveBinding({
        projectId: 'proj_added',
        projectRoot: join(root, 'added-project'),
        requirement: { familyId: 'added-pdk', version: null, manualConfig: null },
      }),
    ])

    await expect(service.listInstallations()).resolves.toEqual([
      expect.objectContaining({ id: moving.id, root: movedRoot }),
      expect.objectContaining({ familyId: 'added-pdk', root: addedRoot }),
    ])
    const inventory = JSON.parse(
      await readFile(join(root, 'state', 'pdk-inventory.json'), 'utf8'),
    ) as {
      bindings: Array<{ installationId: string; projectId: string }>
    }
    expect(inventory.bindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          installationId: moving.id,
          projectId: 'proj_moving',
        }),
        expect.objectContaining({ projectId: 'proj_added' }),
      ]),
    )
  })

  it('uninstalls Managed content only from the managed root', async () => {
    const root = await createTempDir()
    const managedRoot = join(root, 'managed-pdks')
    const pdkRoot = join(managedRoot, 'ics55', '2.0.0')
    await mkdir(pdkRoot, { recursive: true })
    const service = new PdkInventoryService({
      inventoryPath: join(root, 'state', 'pdk-inventory.json'),
      managedRoot,
    })
    const installation = await service.registerManagedInstallation({
      id: 'pdk:ics55:managed:2.0.0',
      displayName: 'ICS55',
      familyId: 'ics55',
      root: pdkRoot,
      version: '2.0.0',
      registrySha256: 'managed-sha',
    })

    await service.removeInstallation(installation.id)

    await expect(stat(pdkRoot)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(service.listInstallations()).resolves.toEqual([])
  })
})

describe('PdkInventoryService workspace Installation preview', () => {
  async function inventory() {
    const root = await createTempDir()
    const inventoryPath = join(root, 'state', 'pdk-inventory.json')
    const ics55Root = join(root, 'ics55')
    const vendorRoot = join(root, 'vendor-pdk')
    const projectRoot = join(root, 'project')
    await mkdir(ics55Root)
    await writeFile(join(ics55Root, 'VERSION'), 'ics55-v2')
    await mkdir(vendorRoot)
    await mkdir(projectRoot)
    const jsonWriter = vi.fn(writeJsonAtomic)
    const service = new PdkInventoryService({
      inventoryPath,
      jsonWriter,
      managedRoot: join(root, 'managed-pdks'),
      verifyIcs55Root: async () => ({
        techLef: join(ics55Root, 'tech.lef'),
        cellLefs: [join(ics55Root, 'cells.lef')],
        liberty: [join(ics55Root, 'cells.lib')],
      }),
    })
    const ics55 = await service.importInstallation({
      displayName: 'ICS55',
      familyId: 'ics55',
      root: ics55Root,
    })
    const vendor = await service.importInstallation({
      displayName: 'Vendor PDK',
      familyId: 'vendor-pdk',
      root: vendorRoot,
    })
    return { ics55, inventoryPath, jsonWriter, projectRoot, service, vendor }
  }

  const ics55 = (version: string | null = null) => ({
    familyId: 'ics55',
    manualConfig: null,
    version,
  })

  async function rejection(promise: Promise<unknown>): Promise<string> {
    return await promise.then(
      () => 'resolved',
      (error: Error) => error.message,
    )
  }

  it('writes a deferred Binding once and treats an equivalent retry as read-only', async () => {
    const { ics55: installation, jsonWriter, projectRoot, service } = await inventory()
    const binding = {
      projectId: 'proj_demo',
      projectRoot,
      installationId: installation.id,
    }
    const options = { preserveDifferentBinding: true }
    jsonWriter.mockClear()
    for (const requirement of [ics55(), { ...ics55(), familyId: 'ICS-55' }]) {
      await expect(
        service.bindInstallation({ ...binding, requirement }, options),
      ).resolves.toEqual(binding)
    }
    expect(jsonWriter).toHaveBeenCalledOnce()
    expect(await service.listBindings()).toEqual([binding])
  })

  it.each(['Installation', 'Requirement'])(
    'preserves an explicitly reselected %s when a deferred Binding arrives late',
    async (change) => {
      const {
        ics55: installation,
        inventoryPath,
        jsonWriter,
        projectRoot,
        service,
      } = await inventory()
      const deferred = {
        projectId: 'proj_demo',
        projectRoot,
        installationId: installation.id,
        requirement: ics55(),
      }
      await service.bindInstallation(deferred)
      const selected = { ...deferred }
      if (change === 'Installation') {
        const root = join(projectRoot, 'second')
        await mkdir(root)
        await writeFile(join(root, 'VERSION'), 'ics55-v2')
        const second = await service.importInstallation({
          displayName: 'Second',
          familyId: 'ics55',
          root,
        })
        selected.installationId = second.id
      } else {
        selected.requirement = ics55('ics55-v2')
      }
      await service.bindInstallation(selected)
      const before = await readFile(inventoryPath, 'utf8')
      jsonWriter.mockClear()
      await expect(
        service.bindInstallation(deferred, { preserveDifferentBinding: true }),
      ).rejects.toThrow(
        'Project PDK Binding already points to another Installation or Requirement',
      )
      expect(jsonWriter).not.toHaveBeenCalled()
      expect(await readFile(inventoryPath, 'utf8')).toBe(before)
    },
  )

  it('previews the Installation creation resolves, without writing the inventory', async () => {
    const { ics55: installation, inventoryPath, projectRoot, service } = await inventory()
    const request = { projectId: 'proj_demo', projectRoot, requirement: ics55() }
    const before = await readFile(inventoryPath, 'utf8')

    const previewed = await service.previewWorkspaceInstallation(request)

    expect(await readFile(inventoryPath, 'utf8')).toBe(before)
    await service.resolveBinding(request)
    expect(previewed).toEqual(await service.validateWorkspace(request))
    expect(previewed.id).toBe(installation.id)
  })

  it('previews an explicit or unique Installation before ecc init without writing a Binding', async () => {
    const { ics55: installation, inventoryPath, projectRoot, service } = await inventory()
    const request = {
      projectMode: 'create' as const,
      projectRoot: join(projectRoot, 'not-created'),
      requirement: { ...ics55(), familyId: 'icsprout55' },
    }
    const before = await readFile(inventoryPath, 'utf8')
    await expect(service.previewWorkspaceInstallation(request)).resolves.toEqual(
      installation,
    )
    await expect(
      service.previewWorkspaceInstallation({
        ...request,
        projectId: ' ',
        installationId: installation.id,
      }),
    ).resolves.toEqual(installation)
    await expect(
      service.previewWorkspaceInstallation({ ...request, projectRoot: ' ' }),
    ).rejects.toThrow('Project root is required')
    await expect(
      service.previewWorkspaceInstallation({
        ...request,
        requirement: { ...ics55(), familyId: 'vendor-pdk' },
      }),
    ).rejects.toThrow('Manual PDK Configuration is required')
    expect(await readFile(inventoryPath, 'utf8')).toBe(before)
    await expect(stat(request.projectRoot)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('requires a selection for ambiguous new Projects but honors a known Project binding', async () => {
    const { ics55: installation, projectRoot, service } = await inventory()
    const project = { projectRoot, projectId: 'proj_demo', requirement: ics55() }
    await service.bindInstallation({ ...project, installationId: installation.id })
    const root = join(projectRoot, 'second')
    await mkdir(root)
    await writeFile(join(root, 'VERSION'), 'ics55-v2')
    const second = await service.importInstallation({
      displayName: 'Second',
      familyId: 'ics55',
      root,
    })
    const request = { projectRoot, projectMode: 'create' as const, requirement: ics55() }
    await expect(service.previewWorkspaceInstallation(request)).rejects.toThrow(
      'Project PDK Requirement is unbound',
    )
    await expect(
      service.previewWorkspaceInstallation({ ...request, installationId: second.id }),
    ).resolves.toEqual(second)
    await expect(
      service.previewWorkspaceInstallation({ ...request, projectId: project.projectId }),
    ).resolves.toEqual(installation)
    expect(await service.listBindings()).toEqual([
      { projectRoot, projectId: project.projectId, installationId: installation.id },
    ])
  })

  it('still requires identity for existing Project previews and persisted operations', async () => {
    const { ics55: installation, projectRoot, service } = await inventory()
    const request = {
      projectRoot,
      projectId: ' ',
      requirement: ics55(),
      installationId: installation.id,
    }
    await expect(
      service.previewWorkspaceInstallation({ ...request, projectMode: 'select' }),
    ).rejects.toThrow('Project ID is required')
    await expect(service.previewWorkspaceInstallation(request)).rejects.toThrow(
      'Project ID is required',
    )
    await expect(service.resolveBinding(request)).rejects.toThrow(
      'Project ID is required',
    )
    await expect(service.bindInstallation(request)).rejects.toThrow(
      'Project ID is required',
    )
    await expect(service.validateWorkspace(request)).rejects.toThrow(
      'Project ID is required',
    )
    expect(await service.listBindings()).toEqual([])
  })

  it('keeps a drifted Requirement on its bound Installation without syncing it', async () => {
    const { ics55: installation, inventoryPath, projectRoot, service } = await inventory()
    await service.bindInstallation({
      installationId: installation.id,
      projectId: 'proj_demo',
      projectRoot,
      requirement: ics55('ics55-v2'),
    })
    const before = await readFile(inventoryPath, 'utf8')

    await expect(
      service.previewWorkspaceInstallation({
        projectId: 'proj_demo',
        projectRoot,
        requirement: ics55(),
      }),
    ).resolves.toMatchObject({ id: installation.id })
    expect(await readFile(inventoryPath, 'utf8')).toBe(before)
  })

  it('rejects what creation rejects, with the same error', async () => {
    const {
      ics55: installation,
      inventoryPath,
      projectRoot,
      service,
      vendor,
    } = await inventory()
    const project = { projectId: 'proj_demo', projectRoot }
    const before = await readFile(inventoryPath, 'utf8')

    const wrongVersion = { ...project, requirement: ics55('2.0.1') }
    expect(
      await rejection(
        service.previewWorkspaceInstallation({
          ...wrongVersion,
          installationId: installation.id,
        }),
      ),
    ).toBe(
      'PDK Installation does not satisfy the Project Requirement (installation: ics55@ics55-v2, required: ics55@2.0.1)',
    )
    expect(
      await rejection(
        service.previewWorkspaceInstallation({
          ...project,
          installationId: 'pdk:ics55:missing',
          requirement: ics55(),
        }),
      ),
    ).toBe('PDK Installation was not found')
    expect(
      await rejection(
        service.previewWorkspaceInstallation({
          ...project,
          requirement: { familyId: 'other-pdk', manualConfig: null, version: null },
        }),
      ),
    ).toBe('Project PDK Requirement is unbound')
    const vendorRequest = {
      ...project,
      requirement: { familyId: 'vendor-pdk', manualConfig: null, version: null },
    }
    expect(
      await rejection(
        service.previewWorkspaceInstallation({
          ...vendorRequest,
          installationId: vendor.id,
        }),
      ),
    ).toBe('Manual PDK Configuration is required')
    expect(await readFile(inventoryPath, 'utf8')).toBe(before)

    // Creation stops with the same errors.
    expect(
      await rejection(
        service.bindInstallation({ ...wrongVersion, installationId: installation.id }),
      ),
    ).toBe(
      'PDK Installation does not satisfy the Project Requirement (installation: ics55@ics55-v2, required: ics55@2.0.1)',
    )
    await service.bindInstallation({ ...vendorRequest, installationId: vendor.id })
    expect(await rejection(service.validateWorkspace(vendorRequest))).toBe(
      'Manual PDK Configuration is required',
    )
  })
})

it('keeps exact project bindings while only the active verified view is auto-selected', async () => {
  const root = await createTempDir()
  const options = {
    inventoryPath: join(root, 'inventory.json'),
    verifyIcs55Root: async () => ({ techLef: 'tech.lef', cellLefs: [], liberty: [] }),
  }
  const service = new PdkInventoryService(options)
  const request = {
    projectId: 'old',
    projectRoot: root,
    requirement: { familyId: 'ics55', version: null, manualConfig: null },
  }
  async function view(hash: string) {
    const path = join(root, hash)
    await mkdir(path)
    await writeFile(join(path, 'VERSION'), 'ics55-v2')
    const item = { displayName: 'ICS55', familyId: 'ics55', root: path }
    const local = await service.importInstallation(item)
    const verified = await service.importInstallation({
      ...item,
      origin: { provider: 'ecosup', viewDigest: hash.repeat(64) },
    })
    expect(verified.id).toBe(local.id)
    service.setActiveEcosupRoot(verified.root)
    return verified
  }
  const old = await view('a')
  expect((await service.resolveBinding(request))?.installationId).toBe(old.id)
  const next = await view('b')
  const reloaded = new PdkInventoryService(options)
  reloaded.setActiveEcosupRoot(next.root)
  expect((await reloaded.resolveBinding(request))?.installationId).toBe(old.id)
  expect(
    (await reloaded.resolveBinding({ ...request, projectId: 'new' }))?.installationId,
  ).toBe(next.id)
  await expect(reloaded.removeInstallation(old.id)).rejects.toThrow('ecosup')
  expect(await reloaded.listInstallations()).toHaveLength(2)
})

it('prefers the newest ready managed ICS55 PDK with ECC defaults', () => {
  const pdk = (root: string, overrides: Partial<PdkInstallationSnapshot> = {}) =>
    ({
      root,
      familyId: 'ics55',
      readiness: 'ready',
      supportsEccDefaults: true,
      ownership: 'imported',
      version: null,
      ...overrides,
    }) as PdkInstallationSnapshot
  expect(
    selectDefaultIcs55Pdk([
      pdk('/unversioned'),
      pdk('/newer-import', { version: '2.1.0' }),
      pdk('/managed-old', { version: '2.0.0', ownership: 'managed' }),
      pdk('/managed-new', { version: '2.0.1', ownership: 'managed' }),
      pdk('/unsupported', { version: '9.0.0', ownership: 'managed' }),
      pdk('/no-defaults', {
        version: '2.2.0',
        ownership: 'managed',
        supportsEccDefaults: false,
      }),
    ])?.root,
  ).toBe('/managed-new')
})
