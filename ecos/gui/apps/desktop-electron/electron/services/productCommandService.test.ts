import { describe, expect, it, vi } from 'vitest'
import { executeProductCommand } from './productCommandService'

describe('executeProductCommand Workspace creation', () => {
  it('routes DEF View through the owned Workspace runtime', async () => {
    const defView = vi.fn().mockResolvedValue({
      defPath: '/defs/gcd.def',
      directory: '/projects/demo/ws_1/defview',
      geometryManifestPath:
        '/projects/demo/ws_1/defview/output/geometry/geometry.manifest',
      workspaceHandle: 'handle-1',
    })
    const payload = { defPath: '/defs/gcd.def', workspaceHandle: 'handle-1' }

    await expect(
      executeProductCommand({ command: 'workspace.defView', payload }, {
        ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
        runtime: { defView } as never,
      } as never),
    ).resolves.toMatchObject({
      geometryManifestPath:
        '/projects/demo/ws_1/defview/output/geometry/geometry.manifest',
    })
    expect(defView).toHaveBeenCalledWith(payload)
  })

  it('validates and routes explicit Optimization Parent Adoption', async () => {
    const adoptOptimizationCandidate = vi.fn().mockResolvedValue({
      adopted: true,
      workspaceRevision: 8,
    })
    const payload = {
      affectedFlowSteps: ['Place', 'Route'],
      candidateId: 'candidate-1',
      candidateRootRef: '.agent/candidates/candidate-1',
      evidence: { manifestSha256: 'sha256:test' },
      episodeId: 'episode-1',
      expectedWorkspaceRevision: 7,
      idempotencyKey: 'adopt-1',
      parameterPatch: [{ knob_id: 'place.target_density', value: 0.6 }],
      workspaceHandle: 'handle-parent',
    }
    await expect(
      executeProductCommand({ command: 'optimization.adoptCandidate', payload }, {
        adoptOptimizationCandidate,
        ownsWorkspaceHandle: () => true,
      } as never),
    ).resolves.toEqual({ adopted: true, workspaceRevision: 8 })
    expect(adoptOptimizationCandidate).toHaveBeenCalledWith(payload)
  })

  it('routes confirmed Optimization cleanup through the owned Parent handle', async () => {
    const cleanupOptimizationEpisode = vi.fn().mockResolvedValue({ cleaned: true })
    const payload = {
      confirmation: true as const,
      episodeId: 'episode-1',
      executionWorkspaceDirectories: ['/runs/episode-1/candidate-1'],
      parentWorkspaceDirectory: '/runs/parent',
      workspaceHandle: 'handle-parent',
    }
    await expect(
      executeProductCommand({ command: 'optimization.cleanup', payload }, {
        cleanupOptimizationEpisode,
        ownsWorkspaceHandle: () => true,
      } as never),
    ).resolves.toEqual({ cleaned: true })
    expect(cleanupOptimizationEpisode).toHaveBeenCalledWith(payload)
  })

  it.each([
    [{ rerun: 1 }, 'rerun'],
    [{ resume: 'true' }, 'resume'],
    [{ fromStep: '  ' }, 'fromStep'],
    [{ toStep: false }, 'toStep'],
    [{ resume: true, rerun: true }, 'resume and rerun'],
    [{ resume: true, fromStep: 'place' }, 'resume and fromStep'],
    [{ rerun: true, fromStep: 'place' }, 'rerun cannot include'],
    [{ rerun: true, toStep: 'place' }, 'rerun cannot include'],
  ] as const)('rejects invalid flow selectors %j', async (selectors, message) => {
    await expect(
      executeProductCommand(
        {
          command: 'workspace.run',
          payload: {
            workspaceHandle: 'handle',
            expectedWorkspaceRevision: 1,
            idempotencyKey: 'test',
            ...selectors,
          },
        },
        {} as never,
      ),
    ).rejects.toThrow(message)
  })

  it('rejects a guarded Parent Flow start before invoking the Runtime', async () => {
    const startFlowOperation = vi.fn()
    const error = Object.assign(new Error('Optimization is running in the background.'), {
      code: 'OPTIMIZATION_PARENT_GUARDED',
    })
    const authorizeWorkspaceMutation = vi.fn(() => {
      throw error
    })

    await expect(
      executeProductCommand(
        {
          command: 'workspace.run',
          payload: {
            expectedWorkspaceRevision: 7,
            idempotencyKey: 'run-1',
            workspaceHandle: 'handle-parent',
          },
        },
        {
          authorizeWorkspaceMutation,
          ownsWorkspaceHandle: () => true,
          runtime: { startFlowOperation } as never,
        } as never,
      ),
    ).rejects.toMatchObject({ code: 'OPTIMIZATION_PARENT_GUARDED' })
    expect(authorizeWorkspaceMutation).toHaveBeenCalledWith(
      'workspace.run',
      'handle-parent',
      undefined,
    )
    expect(startFlowOperation).not.toHaveBeenCalled()
  })

  it('routes an owned canonical configuration update to the Runtime', async () => {
    const updateWorkspaceConfiguration = vi.fn().mockResolvedValue({
      workspaceRevision: 2,
    })
    const payload = {
      commandId: 'configuration-1',
      configuration: {
        design: { name: 'gcd', topModule: 'gcd', clockPort: 'clk' },
        parameters: { frequency_max: 200 },
        pdk: { familyId: 'ics55' },
      },
      expectedWorkspaceRevision: 1,
      workspaceHandle: 'handle-1',
    }

    await expect(
      executeProductCommand({ command: 'workspace.updateConfiguration', payload }, {
        ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
        runtime: { updateWorkspaceConfiguration } as never,
      } as never),
    ).resolves.toEqual({ workspaceRevision: 2 })
    expect(updateWorkspaceConfiguration).toHaveBeenCalledWith(payload)
  })

  it('keeps Project configuration fields visible to the Runtime boundary', async () => {
    const updateWorkspaceConfiguration = vi.fn().mockRejectedValue(
      Object.assign(new Error('Project-level configuration requires project apply'), {
        code: 'PROJECT_CONFIGURATION_SCOPE',
      }),
    )
    const payload = {
      commandId: 'configuration-1',
      configuration: {
        design: { topModule: 'new_top' },
        parameters: {},
        pdk: {},
      },
      expectedWorkspaceRevision: 1,
      workspaceHandle: 'handle-1',
    }

    await expect(
      executeProductCommand({ command: 'workspace.updateConfiguration', payload }, {
        ownsWorkspaceHandle: () => true,
        runtime: { updateWorkspaceConfiguration } as never,
      } as never),
    ).rejects.toMatchObject({ code: 'PROJECT_CONFIGURATION_SCOPE' })
    expect(updateWorkspaceConfiguration).toHaveBeenCalledWith(payload)
  })

  it('routes Step Parameters without exposing a configuration path', async () => {
    const updateWorkspaceStepConfiguration = vi.fn().mockResolvedValue({
      workspaceRevision: 2,
    })
    const payload = {
      commandId: 'step-configuration-1',
      expectedWorkspaceRevision: 1,
      parameters: { 'floorplan.ifp.thread_number': 8 },
      stepId: 'pre_floorplan',
      workspaceHandle: 'handle-1',
    }

    await expect(
      executeProductCommand({ command: 'workspace.updateStepConfiguration', payload }, {
        ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
        runtime: { updateWorkspaceStepConfiguration } as never,
      } as never),
    ).resolves.toEqual({ workspaceRevision: 2 })
    expect(updateWorkspaceStepConfiguration).toHaveBeenCalledWith(payload)
  })

  it('forwards both the set and unset-only commands with their expected revisions', async () => {
    const key = 'place.placement_initial_learning_rate_max'
    const updateWorkspaceStepConfiguration = vi
      .fn()
      .mockResolvedValueOnce({ workspaceRevision: 2 })
      .mockResolvedValueOnce({ workspaceRevision: 3 })
    const context = {
      ownsWorkspaceHandle: () => true,
      runtime: { updateWorkspaceStepConfiguration },
    } as never
    const scope = { stepId: 'placement', workspaceHandle: 'handle-1' }
    const set = {
      ...scope,
      commandId: 'set',
      expectedWorkspaceRevision: 1,
      parameters: { [key]: 0.1 },
    }
    const unset = {
      ...scope,
      commandId: 'unset',
      expectedWorkspaceRevision: 2,
      parameters: {},
      unsetParameters: [key],
    }
    await expect(
      executeProductCommand(
        { command: 'workspace.updateStepConfiguration', payload: set },
        context,
      ),
    ).resolves.toEqual({ workspaceRevision: 2 })
    await expect(
      executeProductCommand(
        { command: 'workspace.updateStepConfiguration', payload: unset },
        context,
      ),
    ).resolves.toEqual({ workspaceRevision: 3 })
    expect(updateWorkspaceStepConfiguration.mock.calls).toEqual([[set], [unset]])
  })

  it.each([
    [{}, undefined, 'requires at least one parameter'],
    [{}, [' '], 'non-empty keys'],
    [{}, 'place.target_density', 'must be an array'],
    [{}, [null], 'non-empty keys'],
    [{}, ['place.target_density', 'place.target_density'], 'cannot be repeated'],
    [
      { 'place.placement_initial_learning_rate_max': 0.1 },
      ['place.placement_initial_learning_rate_max'],
      'both set and unset',
    ],
  ])(
    'rejects invalid set/unset combinations (%j, %j)',
    async (parameters, unsetParameters, reason) => {
      const updateWorkspaceStepConfiguration = vi.fn()
      await expect(
        executeProductCommand(
          {
            command: 'workspace.updateStepConfiguration',
            payload: {
              commandId: 'invalid',
              expectedWorkspaceRevision: 1,
              workspaceHandle: 'handle-1',
              stepId: 'placement',
              parameters,
              unsetParameters,
            },
          } as never,
          {
            ownsWorkspaceHandle: () => true,
            runtime: { updateWorkspaceStepConfiguration },
          } as never,
        ),
      ).rejects.toThrow(reason)
      expect(updateWorkspaceStepConfiguration).not.toHaveBeenCalled()
    },
  )

  it('rejects a Step Configuration update that still uses options', async () => {
    await expect(
      executeProductCommand(
        {
          command: 'workspace.updateStepConfiguration',
          payload: {
            commandId: 'step-configuration-1',
            expectedWorkspaceRevision: 1,
            options: { ifp: { thread_number: 8 } },
            stepId: 'Floorplan',
            workspaceHandle: 'handle-1',
          },
        } as never,
        {
          ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
          runtime: { updateWorkspaceStepConfiguration: vi.fn() } as never,
        } as never,
      ),
    ).rejects.toThrow('Product Command requires parameters')
  })

  it('routes a workspace update with retainBackup and invalidates the workspace', async () => {
    const updateWorkspace = vi.fn().mockResolvedValue({
      backupDirectory: '/projects/demo/.ws_1.replace-backup-1',
      directory: '/projects/demo/ws_1',
      workspaceRevision: 2,
    })
    const invalidateWorkspace = vi.fn()
    const payload = {
      commandId: 'update-1',
      draft: {
        eccPdkConfig: { externalPaths: ['/macros/sram'] },
        targetDirectory: '/projects/demo/ws_1',
        workspaceBindings: { pdk: { root: '/pdks/ics55' } },
        workspaceSpec: { design: { name: 'gcd' } },
      },
      expectedWorkspaceRevision: 1,
      retainBackup: true,
      workspaceHandle: 'handle-1',
    }

    await expect(
      executeProductCommand({ command: 'workspace.update', payload }, {
        invalidateWorkspace,
        ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
        prepareCreate: vi.fn(async (request) => request),
        runtime: { updateWorkspace } as never,
      } as never),
    ).resolves.toEqual({
      backupDirectory: '/projects/demo/.ws_1.replace-backup-1',
      directory: '/projects/demo/ws_1',
      workspaceRevision: 2,
    })
    expect(updateWorkspace).toHaveBeenCalledWith({
      commandId: 'update-1',
      eccPdkConfig: { externalPaths: ['/macros/sram'] },
      expectedWorkspaceRevision: 1,
      retainBackup: true,
      workspaceBindings: { pdk: { root: '/pdks/ics55' } },
      workspaceHandle: 'handle-1',
      workspaceSpec: { design: { name: 'gcd' } },
    })
    expect(invalidateWorkspace).toHaveBeenCalledWith('/projects/demo/ws_1')
  })

  it('omits retainBackup on permanent-replacement workspace updates', async () => {
    const updateWorkspace = vi.fn().mockResolvedValue({
      directory: '/projects/demo/ws_1',
      workspaceRevision: 2,
    })
    const payload = {
      commandId: 'update-2',
      draft: {
        targetDirectory: '/projects/demo/ws_1',
        workspaceBindings: {},
        workspaceSpec: {},
      },
      expectedWorkspaceRevision: 1,
      workspaceHandle: 'handle-1',
    }

    await executeProductCommand({ command: 'workspace.update', payload }, {
      ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
      prepareCreate: vi.fn(async (request) => request),
      runtime: { updateWorkspace } as never,
    } as never)

    expect(updateWorkspace.mock.calls[0][0]).not.toHaveProperty('retainBackup')
  })

  it('rejects a non-boolean retainBackup on workspace updates', async () => {
    await expect(
      executeProductCommand(
        {
          command: 'workspace.update',
          payload: {
            commandId: 'update-3',
            draft: { workspaceBindings: {}, workspaceSpec: {} },
            expectedWorkspaceRevision: 1,
            retainBackup: 'yes',
            workspaceHandle: 'handle-1',
          },
        } as never,
        {
          ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
          runtime: { updateWorkspace: vi.fn() } as never,
        } as never,
      ),
    ).rejects.toThrow('Workspace update retainBackup must be a boolean')
  })

  it('rejects invalid optional Project identity fields at the command boundary', async () => {
    await expect(
      executeProductCommand(
        {
          command: 'workspace.create',
          payload: {
            commandId: 'command-1',
            projectRoot: 42,
            targetDirectory: '/projects/demo/ws_1',
            workspaceBindings: {},
            workspaceSpec: {},
          },
        } as never,
        {} as never,
      ),
    ).rejects.toThrow('Product Command requires projectRoot')
  })

  it('rejects invalid Max Fanout before preparing workspace creation', async () => {
    const prepareCreate = vi.fn()
    await expect(
      executeProductCommand(
        {
          command: 'workspace.create',
          payload: {
            commandId: 'command-1',
            targetDirectory: '/projects/demo/ws_1',
            workspaceBindings: {},
            workspaceSpec: { parameters: { 'cts.max_fanout': 201 } },
          },
        },
        { prepareCreate } as never,
      ),
    ).rejects.toThrow('Max Fanout must be an integer from 1 to 200.')
    expect(prepareCreate).not.toHaveBeenCalled()
  })

  it('journals registration failure and releases the uncommitted Runtime handle', async () => {
    const failCreate = vi.fn().mockResolvedValue(undefined)
    const releaseWorkspace = vi.fn().mockResolvedValue({ ok: true })
    const registerCreateWorkspace = vi
      .fn()
      .mockRejectedValue(new Error('manifest unavailable'))
    const payload = {
      commandId: 'command-1',
      projectId: 'project-1',
      projectRoot: '/projects/demo',
      targetDirectory: '/projects/demo/ws_1',
      workspaceBindings: {},
      workspaceSpec: {},
    }

    await expect(
      executeProductCommand(
        { command: 'workspace.create', payload },
        {
          executeWorkspaceRun: vi.fn(),
          beginCreate: vi.fn().mockResolvedValue({
            creationId: 'creation-1',
            targetDirectory: payload.targetDirectory,
          }),
          failCreate,
          markCreateWorkspaceCreated: vi.fn().mockResolvedValue(undefined),
          ownsWorkspaceHandle: () => false,
          prepareCreate: vi.fn(async (request) => request),
          registerCreateWorkspace,
          runtime: {
            cancelOperation: vi.fn(),
            candidateCapabilities: vi.fn(),
            candidateRerun: vi.fn(),
            candidateResume: vi.fn(),
            createWorkspace: vi.fn().mockResolvedValue({
              directory: payload.targetDirectory,
              workspaceHandle: 'handle-1',
            }),
            deriveWorkspace: vi.fn(),
            exportSignoff: vi.fn(),
            openWorkspace: vi.fn(),
            releaseWorkspace,
            resetFlow: vi.fn(),
            retryFinalSnapshot: vi.fn(),
            startFlowOperation: vi.fn(),
            startStepOperation: vi.fn(),
            updateWorkspaceStepConfiguration: vi.fn(),
            updateWorkspaceConfiguration: vi.fn(),
            updateWorkspace: vi.fn(),
          },
          trackCreateResult: vi.fn(),
        },
      ),
    ).rejects.toThrow('manifest unavailable')

    expect(failCreate).toHaveBeenCalledWith('creation-1', expect.any(Error))
    expect(releaseWorkspace).toHaveBeenCalledWith({ workspaceHandle: 'handle-1' })
  })

  it('creates the Runtime Workspace at the journal-authorized target', async () => {
    const createWorkspace = vi.fn().mockResolvedValue({})
    const payload = {
      commandId: 'command-1',
      projectRoot: '/projects/link',
      targetDirectory: '/projects/link/ws_1',
      workspaceBindings: {},
      workspaceSpec: {},
    }

    await executeProductCommand(
      { command: 'workspace.create', payload },
      {
        executeWorkspaceRun: vi.fn(),
        beginCreate: vi.fn().mockResolvedValue({
          creationId: 'creation-1',
          targetDirectory: '/projects/real/ws_1',
        }),
        failCreate: vi.fn(),
        markCreateWorkspaceCreated: vi.fn(),
        ownsWorkspaceHandle: () => false,
        prepareCreate: vi.fn(async (request) => request),
        registerCreateWorkspace: vi.fn(),
        runtime: {
          cancelOperation: vi.fn(),
          candidateCapabilities: vi.fn(),
          candidateRerun: vi.fn(),
          candidateResume: vi.fn(),
          createWorkspace,
          deriveWorkspace: vi.fn(),
          exportSignoff: vi.fn(),
          openWorkspace: vi.fn(),
          releaseWorkspace: vi.fn(),
          resetFlow: vi.fn(),
          retryFinalSnapshot: vi.fn(),
          startFlowOperation: vi.fn(),
          startStepOperation: vi.fn(),
          updateWorkspaceStepConfiguration: vi.fn(),
          updateWorkspaceConfiguration: vi.fn(),
          updateWorkspace: vi.fn(),
        },
        trackCreateResult: vi.fn(),
      },
    )

    expect(createWorkspace).toHaveBeenCalledWith({
      ...payload,
      targetDirectory: '/projects/real/ws_1',
    })
  })

  it('routes owned Candidate commands to the Runtime', async () => {
    const candidateCapabilities = vi.fn().mockResolvedValue({
      schema: 'ecc.workspace.candidate_capabilities.v1',
      schemaVersion: 1,
      targets: [],
    })
    const candidateRerun = vi.fn().mockResolvedValue({ operationId: 'operation-1' })
    const candidateResume = vi.fn().mockResolvedValue({ operationId: 'operation-2' })
    const runtime = {
      candidateCapabilities,
      candidateRerun,
      candidateResume,
    } as never
    const context = {
      ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
      runtime,
    } as never
    const rerunPayload = {
      candidateId: 'candidate-1',
      contextSha256: `sha256:${'a'.repeat(64)}`,
      endStep: 'Harden',
      executionScope: 'full_flow',
      expectedWorkspaceRevision: 1,
      idempotencyKey: 'episode-1.intervention-1',
      parameterCardSha256: `sha256:${'b'.repeat(64)}`,
      patch: [{ knob_id: 'place.target_density', value: 0.6 }],
      seed: 17,
      targetStep: 'place',
      workspaceHandle: 'handle-1',
    }

    await expect(
      executeProductCommand(
        { command: 'candidate.capabilities', payload: { workspaceHandle: 'handle-1' } },
        context,
      ),
    ).resolves.toEqual({
      schema: 'ecc.workspace.candidate_capabilities.v1',
      schemaVersion: 1,
      targets: [],
    })
    await expect(
      executeProductCommand(
        { command: 'candidate.rerun', payload: rerunPayload },
        context,
      ),
    ).resolves.toEqual({ operationId: 'operation-1' })
    await expect(
      executeProductCommand(
        {
          command: 'candidate.resume',
          payload: {
            candidateId: 'candidate-1',
            contextSha256: rerunPayload.contextSha256,
            expectedWorkspaceRevision: 1,
            idempotencyKey: 'episode-1.resume-1',
            parameterCardSha256: rerunPayload.parameterCardSha256,
            seed: 17,
            workspaceHandle: 'handle-1',
          },
        },
        context,
      ),
    ).resolves.toEqual({ operationId: 'operation-2' })
    expect(candidateCapabilities).toHaveBeenCalledWith({ workspaceHandle: 'handle-1' })
    expect(candidateRerun).toHaveBeenCalledWith(rerunPayload)
    expect(candidateResume).toHaveBeenCalledWith({
      candidateId: 'candidate-1',
      contextSha256: rerunPayload.contextSha256,
      expectedWorkspaceRevision: 1,
      idempotencyKey: 'episode-1.resume-1',
      parameterCardSha256: rerunPayload.parameterCardSha256,
      seed: 17,
      workspaceHandle: 'handle-1',
    })
  })

  it('opens a calibration replay Workspace without requiring an existing handle', async () => {
    const openWorkspace = vi.fn().mockResolvedValue({
      directory:
        '/work/demo/.agent/optimization/noise-calibration/default-replay-1/workspace',
      workspaceHandle: 'handle-replay',
      workspaceRevision: 1,
    })

    await expect(
      executeProductCommand(
        {
          command: 'workspace.open',
          payload: {
            directory:
              '/work/demo/.agent/optimization/noise-calibration/default-replay-1/workspace',
          },
        },
        {
          ownsWorkspaceHandle: () => false,
          runtime: { openWorkspace } as never,
        } as never,
      ),
    ).resolves.toMatchObject({ workspaceHandle: 'handle-replay' })
    expect(openWorkspace).toHaveBeenCalledWith({
      directory:
        '/work/demo/.agent/optimization/noise-calibration/default-replay-1/workspace',
    })
  })

  it('rejects a Candidate rerun that does not own the Workspace handle', async () => {
    await expect(
      executeProductCommand(
        {
          command: 'candidate.rerun',
          payload: {
            candidateId: 'candidate-1',
            contextSha256: `sha256:${'a'.repeat(64)}`,
            endStep: 'Harden',
            executionScope: 'full_flow',
            expectedWorkspaceRevision: 1,
            idempotencyKey: 'episode-1.intervention-1',
            parameterCardSha256: `sha256:${'b'.repeat(64)}`,
            patch: [{ knob_id: 'place.target_density', value: 0.6 }],
            seed: 17,
            targetStep: 'place',
            workspaceHandle: 'handle-2',
          },
        },
        {
          ownsWorkspaceHandle: () => false,
          runtime: { candidateRerun: vi.fn() } as never,
        } as never,
      ),
    ).rejects.toThrow('Product Command does not own this Workspace handle')
  })

  it('routes an owned Workspace derive to the Runtime', async () => {
    const deriveWorkspace = vi.fn().mockResolvedValue({
      directory: '/runs/gcd_rerun_place',
      workspaceHandle: 'handle-derived',
      workspaceRevision: 1,
    })
    const payload = {
      workspaceHandle: 'handle-1',
      directory: '/runs/gcd',
      targetDirectory: '/runs/gcd_rerun_place',
      resetFromStep: 'place',
      commandId: 'derive-1',
      cause: 'workspace.derived',
    }

    await expect(
      executeProductCommand({ command: 'workspace.derive', payload }, {
        ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
        runtime: { deriveWorkspace } as never,
      } as never),
    ).resolves.toEqual({
      directory: '/runs/gcd_rerun_place',
      workspaceHandle: 'handle-derived',
      workspaceRevision: 1,
    })
    expect(deriveWorkspace).toHaveBeenCalledWith(payload)
  })

  it.each([
    [
      'directory',
      {
        workspaceHandle: 'handle-1',
        targetDirectory: '/runs/gcd_rerun_place',
        resetFromStep: 'place',
      },
      'Product Command requires directory',
    ],
    [
      'targetDirectory',
      {
        workspaceHandle: 'handle-1',
        directory: '/runs/gcd',
        resetFromStep: 'place',
      },
      'Product Command requires targetDirectory',
    ],
    [
      'resetFromStep',
      {
        workspaceHandle: 'handle-1',
        directory: '/runs/gcd',
        targetDirectory: '/runs/gcd_rerun_place',
      },
      'Product Command requires resetFromStep',
    ],
    [
      'a targetDirectory equal to the source directory',
      {
        workspaceHandle: 'handle-1',
        directory: '/runs/gcd',
        targetDirectory: '/runs/gcd',
        resetFromStep: 'place',
      },
      'Product Command requires targetDirectory different from directory',
    ],
  ])('rejects a Workspace derive without %s', async (_case, payload, message) => {
    await expect(
      executeProductCommand({ command: 'workspace.derive', payload }, {
        ownsWorkspaceHandle: () => true,
        runtime: { deriveWorkspace: vi.fn() } as never,
      } as never),
    ).rejects.toThrow(message)
  })

  it('allows an empty resetFromStep for a full reset', async () => {
    const deriveWorkspace = vi.fn().mockResolvedValue({
      directory: '/runs/gcd_rerun_place',
      workspaceHandle: 'handle-derived',
      workspaceRevision: 1,
    })

    await expect(
      executeProductCommand(
        {
          command: 'workspace.derive',
          payload: {
            workspaceHandle: 'handle-1',
            directory: '/runs/gcd',
            targetDirectory: '/runs/gcd_rerun_place',
            resetFromStep: '',
          },
        },
        {
          ownsWorkspaceHandle: (handle: string) => handle === 'handle-1',
          runtime: { deriveWorkspace } as never,
        } as never,
      ),
    ).resolves.toMatchObject({ workspaceHandle: 'handle-derived' })
    expect(deriveWorkspace).toHaveBeenCalledWith(
      expect.objectContaining({ resetFromStep: '' }),
    )
  })

  it('rejects a Workspace derive that does not own the source handle', async () => {
    await expect(
      executeProductCommand(
        {
          command: 'workspace.derive',
          payload: {
            workspaceHandle: 'handle-2',
            directory: '/runs/gcd',
            targetDirectory: '/runs/gcd_rerun_place',
            resetFromStep: 'place',
          },
        },
        {
          ownsWorkspaceHandle: () => false,
          runtime: { deriveWorkspace: vi.fn() } as never,
        } as never,
      ),
    ).rejects.toThrow('Product Command does not own this Workspace handle')
  })

  it('blocks flow mutations while Chip Viewer is saving layout edits', async () => {
    const startFlowOperation = vi.fn()
    await expect(
      executeProductCommand(
        {
          command: 'workspace.run',
          payload: {
            expectedWorkspaceRevision: 4,
            idempotencyKey: 'run-1',
            workspaceHandle: 'handle-1',
          },
        },
        {
          executeWorkspaceRun: vi.fn().mockRejectedValue(
            Object.assign(new Error('Chip Viewer is saving layout edits.'), {
              code: 'WORKSPACE_MUTATION_BUSY',
            }),
          ),
          ownsWorkspaceHandle: () => true,
          runtime: { startFlowOperation } as never,
        } as never,
      ),
    ).rejects.toMatchObject({ code: 'WORKSPACE_MUTATION_BUSY' })
    expect(startFlowOperation).not.toHaveBeenCalled()
  })
})

describe('executeProductCommand resource confirmation validation', () => {
  it.each(['workspace.run', 'workspace.runStep'])(
    'rejects a non-boolean bypass for %s',
    async (command) => {
      await expect(
        executeProductCommand(
          {
            command,
            payload: {
              workspaceHandle: 'handle-1',
              expectedWorkspaceRevision: 1,
              idempotencyKey: 'run-1',
              step: 'Place',
              allowStaleResources: 'false',
            },
          },
          { ownsWorkspaceHandle: () => true, runtime: {} } as never,
        ),
      ).rejects.toThrow('allowStaleResources must be a boolean')
    },
  )
})
