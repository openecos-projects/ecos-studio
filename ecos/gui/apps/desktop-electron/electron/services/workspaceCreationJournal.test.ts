import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WorkspaceCreationJournal,
  type WorkspaceCreationJournalOptions,
} from './workspaceCreationJournal'
import { readWorkspaceCreateCommandIds } from './eccCli/persistedState'
import type { WorkspaceRegistrationEvidence } from './projectManifestService'

const roots: string[] = []

async function journal(
  isWorkspace: (path: string) => Promise<boolean> = vi.fn(async () => false),
  inspectWorkspaceIdentity: WorkspaceCreationJournalOptions['inspectWorkspaceIdentity'] = vi.fn(
    async () => ({}),
  ),
) {
  const root = await mkdtemp(join(tmpdir(), 'ecos-creation-journal-'))
  roots.push(root)
  const settings = new Map<string, unknown>()
  let registration: WorkspaceRegistrationEvidence | null = null
  const projectManifestService = {
    ensureWorkspaceRegistration: vi.fn(async (_projectRoot, workspacePath) => {
      registration ??= evidence(workspacePath)
      return registration
    }),
    inspectWorkspaceRegistration: vi.fn(async () => registration),
    removeWorkspaceRegistration: vi.fn(async (_projectRoot, current) => {
      if (registration?.fingerprint !== current.fingerprint) {
        throw new Error('Registration changed.')
      }
      registration = null
    }),
  }
  const settingsStore = {
    get: vi.fn(async (key: string) => settings.get(key) ?? null) as never,
    set: vi.fn(async (key: string, value: unknown) => {
      settings.set(key, value)
    }) as never,
  }
  const commitDeferredPdkBinding = vi.fn().mockResolvedValue(undefined)
  const options: WorkspaceCreationJournalOptions = {
    canonicalizePaths: async (projectRoot, targetDirectory) => ({
      projectRoot,
      targetDirectory,
    }),
    commitDeferredPdkBinding,
    directory: root,
    inspectWorkspaceIdentity,
    isWorkspace,
    projectManifestService,
    settingsStore,
  }
  return {
    commitDeferredPdkBinding,
    options,
    projectManifestService,
    root,
    service: new WorkspaceCreationJournal(options),
    setRegistration: (value: WorkspaceRegistrationEvidence | null) => {
      registration = value
    },
    settings,
    settingsStore,
  }
}

function evidence(workspacePath: string): WorkspaceRegistrationEvidence {
  return {
    fingerprint: JSON.stringify({ workspace_id: 'ws_1', workspace_path: workspacePath }),
    projectId: 'project-1',
    workspaceId: 'ws_1',
    workspacePath,
  }
}

function recentWorkspace(targetDirectory: string) {
  return {
    designTool: 'backend',
    id: targetDirectory,
    lastOpened: '2026-09-04T00:00:00.000Z',
    name: 'ws_1',
    path: targetDirectory,
  }
}

afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { force: true, recursive: true })),
  )
})

describe('WorkspaceCreationJournal', () => {
  const deferredPdkBinding = {
    installationId: 'pdk:ics55:local',
    requirement: { familyId: 'ics55', version: null, manualConfig: null },
  }

  const workspaceIdentity = { workspaceId: 'ws_1', workspaceRevision: 1 }

  async function pendingIntent(createCommandIds?: string[]) {
    const fixture = await journal(
      async () => true,
      async () => ({ ...workspaceIdentity, createCommandIds }),
    )
    const { root, service } = fixture
    const projectRoot = join(root, 'project')
    const targetDirectory = join(projectRoot, 'ws_1')
    const { creationId } = await service.begin(
      7,
      {
        commandId: 'create-new',
        projectMode: 'create',
        projectRoot,
        targetDirectory,
        workspaceSpec: {},
        workspaceBindings: {},
      },
      { deferredPdkBinding },
    )
    return { ...fixture, creationId, targetDirectory }
  }

  async function pendingCreation() {
    const fixture = await pendingIntent(['create-new'])
    const { root, service, creationId } = fixture
    await service.markWorkspaceCreated(creationId, {}, 7)
    await service.registerWorkspace(creationId, 7)
    const path = join(root, `${creationId}.json`)
    return {
      ...fixture,
      path,
      stored: async () => JSON.parse(await readFile(path, 'utf8')),
    }
  }

  it.each([
    { created: false, createCommandIds: ['other-create'] },
    { created: true, createCommandIds: ['other-create'] },
    { created: true, createCommandIds: [] },
    { created: false, createCommandIds: undefined },
  ])(
    'rejects unowned binding recovery before registration: %o',
    async ({ created, createCommandIds }) => {
      const fixture = await pendingIntent(createCommandIds)
      const { service, creationId, targetDirectory, projectManifestService } = fixture
      if (created) await service.markWorkspaceCreated(creationId, workspaceIdentity, 7)
      await service.markUnfinished(creationId, 'Creation interrupted', 7)
      // Another attempt now owns the same path, even the same workspace ID and revision.
      fixture.setRegistration(evidence(targetDirectory))
      fixture.settings.set('recent_projects', [recentWorkspace(targetDirectory)])

      await expect(service.continueInitialization(creationId, 8)).resolves.toMatchObject({
        recovered: false,
        issue: expect.stringContaining('does not match'),
      })
      expect(fixture.commitDeferredPdkBinding).not.toHaveBeenCalled()
      expect(projectManifestService.ensureWorkspaceRegistration).not.toHaveBeenCalled()
      expect(projectManifestService.removeWorkspaceRegistration).not.toHaveBeenCalled()
      expect(fixture.settingsStore.set).not.toHaveBeenCalled()
    },
  )

  describe.each(['restart', 'continueInitialization'])(
    '%s with an ECC ledger',
    (mode) => {
      it.each([
        { operation: 'derive', commandId: 'command-1', accepted: true },
        { operation: 'refresh', commandId: 'command-1', accepted: true },
        { operation: 'update', commandId: 'command-1', accepted: false },
        { operation: 'delete', commandId: 'command-1', accepted: false },
        { operation: 'derive', commandId: 'other-command', accepted: false },
      ])(
        '$operation / $commandId: accepted=$accepted',
        async ({ operation, commandId, accepted }) => {
          const fixture = await journal(
            async () => true,
            async (directory) => ({
              ...workspaceIdentity,
              createCommandIds: await readWorkspaceCreateCommandIds(directory),
            }),
          )
          const { root, service, options, settings, settingsStore } = fixture
          const projectRoot = join(root, 'project')
          const targetDirectory = join(projectRoot, 'ws_1')
          const { creationId } = await service.begin(7, {
            commandId: 'command-1',
            projectRoot,
            targetDirectory,
            workspaceBindings: {},
            workspaceSpec: {},
          })
          const home = join(targetDirectory, 'home')
          await mkdir(home, { recursive: true })
          await writeFile(
            join(home, 'workspace-commands.json'),
            JSON.stringify({
              schemaVersion: 1,
              commands: { [commandId]: { metadata: { operation } } },
            }),
          )
          await service.markWorkspaceCreated(creationId, workspaceIdentity, 7)
          fixture.setRegistration(evidence(targetDirectory))
          if (mode === 'restart')
            settings.set('recent_projects', [recentWorkspace(targetDirectory)])
          const restarted = new WorkspaceCreationJournal(options)
          if (mode === 'continueInitialization') {
            await expect(
              restarted.continueInitialization(creationId, 8),
            ).resolves.toMatchObject({ recovered: accepted })
          }
          expect(await restarted.allEntries()).toEqual([
            expect.objectContaining({
              creationId,
              status: accepted ? 'recovered' : 'unfinished',
            }),
          ])
          if (accepted) {
            expect(settings.get('recent_projects')).toEqual([
              expect.objectContaining({ path: targetDirectory }),
            ])
          } else {
            expect(settingsStore.set).not.toHaveBeenCalled()
          }
        },
      )
    },
  )

  it('recovers an interrupted intent when ECC recorded its create command', async () => {
    const { service, creationId, targetDirectory, commitDeferredPdkBinding } =
      await pendingIntent(['create-new'])
    await service.markUnfinished(creationId, 'Lost create response', 7)
    await expect(service.continueInitialization(creationId, 8)).resolves.toEqual({
      recovered: true,
    })
    expect(commitDeferredPdkBinding).toHaveBeenCalledWith(
      deferredPdkBinding,
      targetDirectory,
    )
  })

  it('requires the owner to commit the journaled PDK binding before completion', async () => {
    const { service, creationId, settings, stored, targetDirectory } =
      await pendingCreation()
    settings.set('recent_projects', [recentWorkspace(targetDirectory)])
    expect((await stored()).intent).toMatchObject({
      deferredPdkBinding,
      pdkBindingCommitted: false,
    })
    await expect(service.markPdkBindingCommitted(creationId, 8)).rejects.toThrow(
      'not owned',
    )
    await expect(service.complete(creationId, 7)).rejects.toThrow(
      'PDK binding is not committed',
    )
    await service.markPdkBindingCommitted(creationId, 7)
    expect((await stored()).intent.pdkBindingCommitted).toBe(true)
    await service.complete(creationId, 7)
    expect(await service.allEntries()).toEqual([])
  })

  it('does not auto-complete an unbound creation on restart even with both registrations', async () => {
    const {
      options,
      creationId,
      settings,
      targetDirectory,
      commitDeferredPdkBinding,
      stored,
    } = await pendingCreation()
    settings.set('recent_projects', [recentWorkspace(targetDirectory)])
    const restarted = new WorkspaceCreationJournal(options)
    expect(await restarted.allEntries()).toEqual([
      expect.objectContaining({ status: 'unfinished', creationId }),
    ])
    expect((await stored()).intent.deferredPdkBinding).toEqual(deferredPdkBinding)
    expect(commitDeferredPdkBinding).not.toHaveBeenCalled()
    await expect(restarted.continueInitialization(creationId, 8)).resolves.toEqual({
      recovered: true,
    })
    expect(commitDeferredPdkBinding).toHaveBeenCalledWith(
      deferredPdkBinding,
      targetDirectory,
    )
  })

  it('does not trust a completed stage without a deferred binding commit marker', async () => {
    const { options, creationId, path, stored } = await pendingCreation()
    const record = await stored()
    delete record.intent.pdkBindingCommitted
    record.stage = 'completed'
    record.applicationRegistration = {
      beforeFingerprint: null,
      introduced: true,
      registeredFingerprint: 'recent',
    }
    await writeFile(path, JSON.stringify(record))
    const restarted = new WorkspaceCreationJournal(options)
    expect(await restarted.allEntries()).toEqual([
      expect.objectContaining({ status: 'unfinished', creationId }),
    ])
    expect((await stored()).intent.deferredPdkBinding).toEqual(deferredPdkBinding)
  })

  it('retains a failed binding for Continue and never retries it after the commit was recorded', async () => {
    const {
      service,
      options,
      creationId,
      settings,
      stored,
      targetDirectory,
      commitDeferredPdkBinding,
    } = await pendingCreation()
    await service.markUnfinished(creationId, 'finalize failed', 7)
    const conflict =
      'Project PDK Binding already points to another Installation or Requirement'
    commitDeferredPdkBinding.mockRejectedValueOnce(new Error(conflict))
    await expect(service.continueInitialization(creationId, 8)).resolves.toEqual({
      recovered: false,
      issue: conflict,
    })
    expect(await stored()).toMatchObject({
      status: 'unfinished',
      issue: conflict,
      intent: { deferredPdkBinding, pdkBindingCommitted: false },
    })
    expect(options.settingsStore.set).not.toHaveBeenCalled()
    expect(settings.has('recent_projects')).toBe(false)

    vi.mocked(options.settingsStore.set).mockRejectedValueOnce(
      new Error('settings unavailable'),
    )
    await expect(service.continueInitialization(creationId, 8)).rejects.toThrow(
      'settings unavailable',
    )
    expect((await stored()).intent.pdkBindingCommitted).toBe(true)
    const restarted = new WorkspaceCreationJournal(options)
    await expect(restarted.continueInitialization(creationId, 9)).resolves.toEqual({
      recovered: true,
    })
    expect(commitDeferredPdkBinding).toHaveBeenCalledTimes(2)
    expect(settings.get('recent_projects')).toEqual([
      expect.objectContaining({ path: targetDirectory }),
    ])
  })

  it('preserves manifest ownership for Abandon after failed finalization and recovery', async () => {
    const { service, options, creationId, projectManifestService, targetDirectory } =
      await pendingCreation()
    await service.markUnfinished(creationId, 'finalize failed', 7)
    const restarted = new WorkspaceCreationJournal({
      ...options,
      commitDeferredPdkBinding: undefined,
    })
    await expect(restarted.continueInitialization(creationId, 8)).resolves.toEqual({
      recovered: false,
      issue: expect.stringContaining('unavailable'),
    })
    await expect(restarted.abandon(creationId, 8)).resolves.toEqual({ abandoned: true })
    expect(projectManifestService.removeWorkspaceRegistration).toHaveBeenCalledWith(
      join(options.directory, 'project'),
      evidence(targetDirectory),
    )
  })

  it('does not claim a changed manifest registration when binding recovery fails', async () => {
    const {
      service,
      creationId,
      setRegistration,
      targetDirectory,
      commitDeferredPdkBinding,
    } = await pendingCreation()
    await service.markUnfinished(creationId, 'finalize failed', 7)
    setRegistration({ ...evidence(targetDirectory), fingerprint: 'changed' })
    commitDeferredPdkBinding.mockRejectedValueOnce(new Error('PDK missing'))
    await expect(service.continueInitialization(creationId, 8)).resolves.toEqual({
      recovered: false,
      issue: 'PDK missing',
    })
    await expect(service.abandon(creationId, 8)).rejects.toThrow(
      'ownership cannot be confirmed',
    )
  })

  it.each([
    { pdkBindingCommitted: 'true' },
    { deferredPdkBinding: { ...deferredPdkBinding, installationId: ' ' } },
    {
      deferredPdkBinding: {
        ...deferredPdkBinding,
        requirement: {
          ...deferredPdkBinding.requirement,
          manualConfig: { techLef: 'tech', cellLefs: [1], liberty: ['lib'] },
        },
      },
    },
  ])('quarantines malformed deferred binding evidence: %o', async (invalid) => {
    const { options, path, stored, commitDeferredPdkBinding } = await pendingCreation()
    const record = await stored()
    Object.assign(record.intent, invalid)
    await writeFile(path, JSON.stringify(record))
    const restarted = new WorkspaceCreationJournal(options)
    expect(await restarted.allEntries()).toEqual([
      expect.objectContaining({ status: 'invalid' }),
    ])
    expect(commitDeferredPdkBinding).not.toHaveBeenCalled()
  })

  it('writes authorized intent atomically and removes it only after completion', async () => {
    const { root, service, setRegistration, settings } = await journal()
    const targetDirectory = join(root, 'project', 'ws_1')
    const record = await service.begin(7, {
      commandId: 'command-1',
      projectId: 'project-1',
      projectRoot: join(root, 'project'),
      targetDirectory,
      workspaceBindings: { inputs: {} },
      workspaceSpec: { design: { name: 'gcd' } },
    })

    expect(await service.entriesForWindow(7)).toEqual([
      expect.objectContaining({
        creationId: record.creationId,
        ownerWindowId: 7,
        stage: 'intent-recorded',
        status: 'active',
        targetDirectory,
      }),
    ])
    expect((await readdir(root)).filter((name) => name.endsWith('.tmp'))).toEqual([])
    const stored = JSON.parse(
      await readFile(join(root, `${record.creationId}.json`), 'utf8'),
    )
    expect(stored.intent.workspaceSpec).toEqual({ design: { name: 'gcd' } })

    await service.markWorkspaceCreated(
      record.creationId,
      {
        workspaceId: 'engineering-1',
        workspaceRevision: 2,
      },
      7,
    )
    expect(await service.entriesForWindow(7)).toEqual([
      expect.objectContaining({ stage: 'workspace-created' }),
    ])

    setRegistration(evidence(targetDirectory))
    await service.registerWorkspace(record.creationId, 7)
    expect(await service.entriesForWindow(7)).toEqual([
      expect.objectContaining({ stage: 'manifest-registered' }),
    ])
    await service.markWorkspaceCreated(record.creationId, {}, 7)
    expect(await service.entriesForWindow(7)).toEqual([
      expect.objectContaining({ stage: 'manifest-registered' }),
    ])
    settings.set('recent_projects', [recentWorkspace(targetDirectory)])
    await service.complete(record.creationId, 7)
    expect(await readdir(root)).toEqual([])
  })

  it('loads interrupted and corrupt records as attention without deleting targets', async () => {
    const { root, service } = await journal()
    const targetDirectory = join(root, 'project', 'ws_1')
    await mkdir(targetDirectory, { recursive: true })
    const record = await service.begin(8, {
      commandId: 'command-2',
      projectRoot: join(root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await writeFile(join(root, 'corrupt.json'), '{', 'utf8')

    const restarted = new WorkspaceCreationJournal({
      canonicalizePaths: async (projectRoot, targetDirectory) => ({
        projectRoot,
        targetDirectory,
      }),
      directory: root,
      inspectWorkspaceIdentity: async () => ({}),
      isWorkspace: async () => false,
      projectManifestService: {
        ensureWorkspaceRegistration: vi.fn(),
        inspectWorkspaceRegistration: vi.fn(async () => null),
        removeWorkspaceRegistration: vi.fn(),
      },
      settingsStore: {
        get: vi.fn(async () => null) as never,
        set: vi.fn() as never,
      },
    })
    await restarted.initialize()
    const entries = await restarted.entriesForWindow(999)

    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          creationId: record.creationId,
          status: 'unfinished',
          targetDirectory,
        }),
        expect.objectContaining({ status: 'invalid' }),
      ]),
    )
    expect(await readdir(targetDirectory)).toEqual([])
    await expect(restarted.abandon('corrupt', 999)).rejects.toThrow('manual quarantine')
    expect(await readdir(root)).toContain('corrupt.json')
  })

  it('rejects active creation actions from a different window', async () => {
    const { root, service } = await journal()
    const record = await service.begin(7, {
      commandId: 'command-owner',
      projectRoot: join(root, 'project'),
      targetDirectory: join(root, 'project', 'ws_1'),
      workspaceBindings: {},
      workspaceSpec: {},
    })

    await expect(service.markWorkspaceCreated(record.creationId, {}, 8)).rejects.toThrow(
      'not owned by this window',
    )
    await expect(service.abandon(record.creationId, 7)).rejects.toThrow(
      'not awaiting recovery',
    )
  })

  it('serializes Force-quit unfinished state ahead of later stage writes', async () => {
    const { root, service } = await journal()
    const record = await service.begin(7, {
      commandId: 'command-force-race',
      projectRoot: join(root, 'project'),
      targetDirectory: join(root, 'project', 'ws_1'),
      workspaceBindings: {},
      workspaceSpec: {},
    })

    const persistUnfinished = service.markActiveUnfinished(new Set([7]))
    const lateStage = service.markWorkspaceCreated(record.creationId, {}, 7)
    await persistUnfinished

    await expect(lateStage).rejects.toThrow('not owned by this window')
    await expect(service.entriesForWindow(7)).resolves.toEqual([
      expect.objectContaining({ status: 'unfinished' }),
    ])
  })

  it('reports malformed persisted fields as invalid without inspecting the target', async () => {
    const first = await journal()
    const targetDirectory = join(first.root, 'project', 'ws_1')
    const record = await first.service.begin(1, {
      commandId: 'command-malformed',
      projectRoot: join(first.root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    const journalPath = join(first.root, `${record.creationId}.json`)
    const stored = JSON.parse(await readFile(journalPath, 'utf8'))
    delete stored.createdAt
    await writeFile(journalPath, JSON.stringify(stored), 'utf8')
    const isWorkspace = vi.fn(async () => true)
    const restarted = new WorkspaceCreationJournal({
      canonicalizePaths: async (projectRoot, target) => ({
        projectRoot,
        targetDirectory: target,
      }),
      directory: first.root,
      inspectWorkspaceIdentity: async () => ({}),
      isWorkspace,
      projectManifestService: first.projectManifestService,
      settingsStore: first.settingsStore,
    })

    await restarted.initialize()

    expect(await restarted.entriesForWindow(1)).toEqual([
      expect.objectContaining({ creationId: record.creationId, status: 'invalid' }),
    ])
    expect(isWorkspace).not.toHaveBeenCalled()
  })

  it('continues only a complete Workspace and abandons without deleting files', async () => {
    const isWorkspace = vi.fn(async () => true)
    const { projectManifestService, root, service, settings } = await journal(isWorkspace)
    const targetDirectory = join(root, 'project', 'ws_1')
    await mkdir(targetDirectory, { recursive: true })
    await writeFile(join(targetDirectory, 'keep.txt'), 'keep', 'utf8')
    const first = await service.begin(1, {
      commandId: 'command-3',
      projectRoot: join(root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await service.markUnfinished(first.creationId, 'Application exited.', 1)

    await expect(service.continueInitialization(first.creationId, 1)).resolves.toEqual({
      recovered: true,
    })
    expect(isWorkspace).toHaveBeenCalledWith(targetDirectory)
    expect(projectManifestService.ensureWorkspaceRegistration).toHaveBeenCalledWith(
      join(root, 'project'),
      targetDirectory,
      undefined,
    )
    expect(settings.get('recent_projects')).toEqual([
      expect.objectContaining({ path: targetDirectory }),
    ])

    const second = await service.begin(1, {
      commandId: 'command-4',
      projectRoot: join(root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await service.markUnfinished(second.creationId, 'Application exited.', 1)
    await expect(service.abandon(second.creationId, 1)).resolves.toEqual({
      abandoned: true,
    })
    expect(await readFile(join(targetDirectory, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('recovers and abandons after a failed create removed its new Project root', async () => {
    const { projectManifestService, root, service, settingsStore } = await journal()
    const projectRoot = join(root, 'new-project')
    const targetDirectory = join(projectRoot, 'ws_1')
    const record = await service.begin(1, {
      commandId: 'command-removed-root',
      projectMode: 'create',
      projectRoot,
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    // `ecc init` made the root; a later command failed and the root was removed.
    await mkdir(projectRoot)
    await rm(projectRoot, { recursive: true })
    await service.markUnfinished(record.creationId, 'ecc project apply failed', 1)

    const restarted = new WorkspaceCreationJournal({
      canonicalizePaths: async (projectRoot, targetDirectory) => ({
        projectRoot,
        targetDirectory,
      }),
      directory: root,
      inspectWorkspaceIdentity: vi.fn(async () => ({})),
      isWorkspace: vi.fn(async () => false),
      projectManifestService,
      settingsStore,
    })
    expect(await restarted.entriesForWindow(2)).toEqual([
      expect.objectContaining({
        creationId: record.creationId,
        issue: 'ecc project apply failed',
        status: 'unfinished',
        targetDirectory,
      }),
    ])
    await expect(restarted.continueInitialization(record.creationId, 2)).resolves.toEqual(
      {
        issue: 'The target is not a complete ECOS Workspace. Files were left unchanged.',
        recovered: false,
      },
    )
    await expect(restarted.abandon(record.creationId, 2)).resolves.toEqual({
      abandoned: true,
    })
    expect(await restarted.entriesForWindow(2)).toEqual([])
    expect(projectManifestService.removeWorkspaceRegistration).not.toHaveBeenCalled()
  })

  it('stops recovery when the created Workspace identity changed', async () => {
    const inspectWorkspaceIdentity = vi.fn(async () => ({
      workspaceId: 'engineering-other',
      workspaceRevision: 3,
    }))
    const { root, service } = await journal(
      vi.fn(async () => true),
      inspectWorkspaceIdentity,
    )
    const record = await service.begin(1, {
      commandId: 'command-identity',
      projectRoot: join(root, 'project'),
      targetDirectory: join(root, 'project', 'ws_1'),
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await service.markWorkspaceCreated(
      record.creationId,
      { workspaceId: 'engineering-created', workspaceRevision: 2 },
      1,
    )
    await service.markUnfinished(record.creationId, 'Interrupted.', 1)

    await expect(service.continueInitialization(record.creationId, 1)).resolves.toEqual(
      expect.objectContaining({
        issue: expect.stringContaining('does not match'),
        recovered: false,
      }),
    )
  })

  it('retains the journal when normal completion cannot confirm Project registration', async () => {
    const { root, service, settings } = await journal(async () => true)
    const targetDirectory = join(root, 'project', 'ws_1')
    const record = await service.begin(1, {
      commandId: 'command-5',
      projectRoot: join(root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await service.markWorkspaceCreated(record.creationId, {}, 1)
    settings.set('recent_projects', [recentWorkspace(targetDirectory)])

    await expect(service.complete(record.creationId, 1)).rejects.toThrow(
      'Project manifest does not contain',
    )
    expect(await readdir(root)).toContain(`${record.creationId}.json`)
  })

  it('abandons only exact registrations introduced after the journal began', async () => {
    const first = await journal(async () => false)
    const targetDirectory = join(first.root, 'project', 'ws_1')
    await mkdir(targetDirectory, { recursive: true })
    await writeFile(join(targetDirectory, 'keep.txt'), 'keep', 'utf8')
    const record = await first.service.begin(1, {
      commandId: 'command-ownership',
      projectRoot: join(first.root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    first.setRegistration(evidence(targetDirectory))
    await first.service.registerWorkspace(record.creationId, 1)
    await first.service.markUnfinished(record.creationId, 'Interrupted.', 1)

    await expect(first.service.abandon(record.creationId, 1)).resolves.toEqual({
      abandoned: true,
    })

    expect(
      first.projectManifestService.removeWorkspaceRegistration,
    ).toHaveBeenCalledOnce()
    expect(first.settings.has('recent_projects')).toBe(false)
    expect(await readFile(join(targetDirectory, 'keep.txt'), 'utf8')).toBe('keep')
  })

  it('keeps registrations and journal when a post-crash owner cannot be proved', async () => {
    const first = await journal(async () => false)
    const targetDirectory = join(first.root, 'project', 'ws_1')
    const record = await first.service.begin(1, {
      commandId: 'command-unproved',
      projectRoot: join(first.root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    first.setRegistration(evidence(targetDirectory))
    await first.service.registerWorkspace(record.creationId, 1)
    first.settings.set('recent_projects', [recentWorkspace(targetDirectory)])
    await first.service.markUnfinished(record.creationId, 'Interrupted.', 1)

    await expect(first.service.abandon(record.creationId, 1)).rejects.toThrow(
      'ownership cannot be confirmed',
    )
    expect(
      first.projectManifestService.removeWorkspaceRegistration,
    ).not.toHaveBeenCalled()
    expect(first.settings.get('recent_projects')).toHaveLength(1)
    expect(await readdir(first.root)).toContain(`${record.creationId}.json`)
  })

  it('reconciles an unambiguously completed interrupted creation on startup', async () => {
    const isWorkspace = vi.fn(async () => true)
    const first = await journal(isWorkspace)
    const targetDirectory = join(first.root, 'project', 'ws_1')
    const record = await first.service.begin(1, {
      commandId: 'command-6',
      projectRoot: join(first.root, 'project'),
      targetDirectory,
      workspaceBindings: {},
      workspaceSpec: {},
    })
    await first.service.markWorkspaceCreated(record.creationId, {}, 1)
    first.setRegistration(evidence(targetDirectory))
    first.settings.set('recent_projects', [recentWorkspace(targetDirectory)])

    const restarted = new WorkspaceCreationJournal({
      canonicalizePaths: async (projectRoot, targetDirectory) => ({
        projectRoot,
        targetDirectory,
      }),
      directory: first.root,
      inspectWorkspaceIdentity: async () => ({}),
      isWorkspace,
      projectManifestService: first.projectManifestService,
      settingsStore: first.settingsStore,
    })
    await restarted.initialize()

    expect(await readdir(first.root)).toEqual([])
    expect(await restarted.entriesForWindow(1)).toEqual([
      expect.objectContaining({
        creationId: record.creationId,
        status: 'recovered',
      }),
    ])
  })
})
