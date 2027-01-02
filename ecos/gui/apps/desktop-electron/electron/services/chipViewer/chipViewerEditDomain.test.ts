import { describe, expect, it, vi } from 'vitest'
import type { EccLayoutEditPatch } from '@ecos-studio/shared'
import {
  chipViewerEccStepId,
  chipViewerSessionStepKey,
  chipViewerStepKey,
  chipViewerStepsMatch,
  resolveChipViewerEditDomain,
} from './chipViewerEditDomain'
import { ChipViewerProcessRegistry } from './chipViewerProcessRegistry'
import { ChipViewerSessions } from './chipViewerSessions'
import type { ViewerCallbacks } from './chipViewerIpcServer'
import { handleWireControl } from './chipViewerWireEdits'

describe('resolveChipViewerEditDomain', () => {
  it.each([
    ['pre_floorplan', 'macro'],
    ['02_pre_floorplan_ecc', 'macro'],
    ['macro_placement', 'macro'],
    ['03_macro_placement_ecc', 'macro'],
    ['post_floorplan', 'pdn'],
    ['04_post_floorplan_ecc', 'pdn'],
    ['routing', 'routing'],
    ['07_routing_placeopt', 'routing'],
    ['filler', 'routing'],
    ['08_filler_ecc', 'routing'],
    ['placement', 'none'],
    ['05_placement_placeopt', 'none'],
    ['cts', 'none'],
    ['06_cts_placeopt', 'none'],
    ['routing_magic', 'none'],
    ['01_routing', 'none'],
  ] as const)('maps %s to edit domain %s', (step, expected) => {
    expect(resolveChipViewerEditDomain(step)).toBe(expected)
    expect(resolveChipViewerEditDomain(step, 'replay')).toBe('none')
  })

  it('canonicalizes known ECC step directories for CLI invocations while keeping unknown selectors verbatim', () => {
    expect(chipViewerEccStepId('07_routing_placeopt')).toBe('routing')
    expect(chipViewerEccStepId('08_filler_ecc')).toBe('filler')
    expect(chipViewerEccStepId('04_post_floorplan_ecc')).toBe('post_floorplan')
    expect(chipViewerEccStepId('03_macro_placement_ecc')).toBe('macro_placement')
    expect(chipViewerEccStepId('routing')).toBe('routing')
    expect(chipViewerEccStepId('routing_magic')).toBe('routing_magic')
  })

  it('keeps directory-launched viewer sessions connected and verifies/saves wire edits against canonical native patches', async () => {
    expect(chipViewerStepKey('07_routing_placeopt')).toBe('routing')
    expect(chipViewerStepKey('03_macro_placement_ecc')).toBe('macroplacement')

    const callbacks: ViewerCallbacks[] = []
    const onState = vi.fn()
    const registry = new ChipViewerProcessRegistry({
      createServer: (cb) => {
        callbacks.push(cb)
        return {
          listen: vi.fn().mockResolvedValue(42000),
          ready: Promise.resolve(true),
          token: 'tok',
          sendCommand: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(),
        } as never
      },
      isSaving: () => false,
      onState,
      onSelection: vi.fn(),
    })

    const workspace = '/tmp/ws'
    const cases = [
      {
        launchStep: '07_routing_placeopt',
        nativeStep: 'routing',
        editDomain: 'routing' as const,
        opDomain: 'net' as const,
      },
      {
        launchStep: '08_filler_ecc',
        nativeStep: 'filler',
        editDomain: 'routing' as const,
        opDomain: 'net' as const,
      },
      {
        launchStep: '04_post_floorplan_ecc',
        nativeStep: 'post_floorplan',
        editDomain: 'pdn' as const,
        opDomain: 'pdn' as const,
      },
      {
        launchStep: 'routing',
        nativeStep: 'routing',
        editDomain: 'routing' as const,
        opDomain: 'net' as const,
      },
    ]

    for (const [index, entry] of cases.entries()) {
      const dir =
        entry.launchStep === 'routing' ? '07_routing_placeopt' : entry.launchStep
      const manifest = `${workspace}/${dir}/output/geometry/geometry.manifest`
      const editDir = `${workspace}/.edit-${index}`
      await registry.start(
        {
          projectPath: workspace,
          step: entry.launchStep,
          mode: 'edit',
          editDomain: entry.editDomain,
          theme: 'light',
        },
        'edit',
        {
          geometryManifestPath: manifest,
          workspaceStepDirectory: `${workspace}/${dir}`,
          editCommandDirectory: editDir,
          spawned: true,
        },
        { manifest },
      )
      callbacks[index]!.onHello({
        type: 'hello',
        protocol_version: 1,
        token: 'tok',
        pid: 1000 + index,
        mode: 'edit',
        theme: 'light',
        capabilities: ['edit_ipc'],
      })
      callbacks[index]!.onStateChanged({
        mode: 'edit',
        step: entry.nativeStep,
        manifest_path: manifest,
        theme: 'light',
        dirty: true,
        busy: false,
        snapshot_updating: false,
        snapshot_epoch: 1,
      })

      expect(registry.hasProcess(workspace, entry.launchStep)).toBe(true)
      expect(registry.hasProcess(workspace, entry.nativeStep)).toBe(true)
      expect(registry.find(workspace, 'edit', entry.launchStep)).toBeDefined()
      expect(registry.isEditSnapshotCurrent(workspace, entry.launchStep, editDir)).toBe(
        true,
      )
      const target = registry.currentEditTarget(workspace, editDir)
      expect(target).toEqual({ step: entry.launchStep, manifest })

      const patch: EccLayoutEditPatch = {
        schema_version: 1,
        units: 'dbu',
        step: entry.nativeStep,
        ops: [
          {
            op: 'add_wire',
            net: entry.opDomain === 'pdn' ? 'VDD' : 'clk',
            domain: entry.opDomain,
            layer: 'M1',
            points: [
              [0, 0],
              [2000, 0],
            ],
          },
        ],
      }
      const verifyLayoutWireEdits = vi.fn().mockResolvedValue({
        ok: true,
        diagnostics: [],
        summary: { added: 1 },
      })
      const applyLayoutWireEdits = vi.fn().mockResolvedValue({
        ok: true,
        applied_count: 1,
        workspace_revision: 8,
        diagnostics: [],
        summary: { added: 1 },
      })
      const context = {
        bridgeId: `bridge-${index}`,
        workspaceHandle: 'ws-handle',
        workspaceRevision: 7,
        geometryManifestPath: target!.manifest,
        step: target!.step,
        dirty: true,
      }
      const onCommitted = vi.fn()

      const verified = await handleWireControl(
        { action: 'verify', command_id: 'v1', edit_kind: 'wire', patch },
        context,
        { verifyLayoutWireEdits, applyLayoutWireEdits },
        onCommitted,
      )
      expect(verified.accepted).toBe(true)
      expect(verifyLayoutWireEdits).toHaveBeenCalledWith({
        workspaceHandle: 'ws-handle',
        step: entry.nativeStep,
        patch,
      })

      const saved = await handleWireControl(
        { action: 'save', command_id: 's1', edit_kind: 'wire', patch },
        context,
        { verifyLayoutWireEdits, applyLayoutWireEdits },
        onCommitted,
      )
      expect(saved.accepted).toBe(true)
      expect(saved.workspace_revision).toBe(8)
      expect(context.workspaceRevision).toBe(8)
      expect(context.dirty).toBe(false)
      expect(onCommitted).toHaveBeenCalledTimes(1)
      expect(applyLayoutWireEdits).toHaveBeenCalledWith({
        workspaceHandle: 'ws-handle',
        step: entry.nativeStep,
        patch,
        commandId: `bridge-${index}:s1`,
        expectedWorkspaceRevision: 7,
      })
    }

    const macroManifest = `${workspace}/03_macro_placement_ecc/output/geometry/geometry.manifest`
    await registry.start(
      {
        projectPath: workspace,
        step: '03_macro_placement_ecc',
        mode: 'edit',
        editDomain: 'macro',
        theme: 'light',
      },
      'edit',
      {
        geometryManifestPath: macroManifest,
        workspaceStepDirectory: `${workspace}/03_macro_placement_ecc`,
        editCommandDirectory: `${workspace}/.edit-macro`,
        spawned: true,
      },
      { manifest: macroManifest },
    )
    callbacks[cases.length]!.onHello({
      type: 'hello',
      protocol_version: 1,
      token: 'tok',
      pid: 2000,
      mode: 'edit',
      theme: 'light',
      capabilities: ['edit_ipc'],
    })
    callbacks[cases.length]!.onStateChanged({
      mode: 'edit',
      step: 'macro_placement',
      manifest_path: macroManifest,
      theme: 'light',
      dirty: false,
      busy: false,
      snapshot_updating: false,
      snapshot_epoch: 1,
    })
    expect(
      registry.isEditSnapshotCurrent(
        workspace,
        '03_macro_placement_ecc',
        `${workspace}/.edit-macro`,
      ),
    ).toBe(true)
    expect(registry.find(workspace, 'edit', '03_macro_placement_ecc')).toBeDefined()
    expect(onState).toHaveBeenCalled()
  })

  it('keeps distinct routing step directories separate in session keys and process lookup', async () => {
    expect(chipViewerSessionStepKey('07_route_ecc')).not.toBe(
      chipViewerSessionStepKey('07_routing_placeopt'),
    )
    expect(
      chipViewerStepsMatch('07_route_ecc', '07_routing_placeopt', '/tmp/ws/07_route_ecc'),
    ).toBe(false)
    expect(
      chipViewerStepsMatch('routing', '07_routing_placeopt', '/tmp/ws/07_route_ecc'),
    ).toBe(false)
    expect(
      chipViewerStepsMatch(
        'routing',
        '07_routing_placeopt',
        '/tmp/ws/07_routing_placeopt',
      ),
    ).toBe(true)

    const callbacks: ViewerCallbacks[] = []
    const registry = new ChipViewerProcessRegistry({
      createServer: (cb) => {
        callbacks.push(cb)
        return {
          listen: vi.fn().mockResolvedValue(42001),
          ready: Promise.resolve(true),
          token: 'tok',
          sendCommand: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(),
        } as never
      },
      isSaving: () => false,
      onState: vi.fn(),
      onSelection: vi.fn(),
    })

    const workspace = '/tmp/ws'
    const legacyManifest = `${workspace}/07_route_ecc/output/geometry/geometry.manifest`
    await registry.start(
      {
        projectPath: workspace,
        step: '07_route_ecc',
        mode: 'edit',
        editDomain: 'routing',
        theme: 'light',
      },
      'edit',
      {
        geometryManifestPath: legacyManifest,
        workspaceStepDirectory: `${workspace}/07_route_ecc`,
        editCommandDirectory: `${workspace}/.edit-legacy`,
        spawned: true,
      },
      { manifest: legacyManifest },
    )
    callbacks[0]!.onHello({
      type: 'hello',
      protocol_version: 1,
      token: 'tok',
      pid: 3001,
      mode: 'edit',
      theme: 'light',
      capabilities: ['edit_ipc'],
    })

    expect(registry.find(workspace, 'edit', '07_route_ecc')).toBeDefined()
    expect(registry.find(workspace, 'edit', '07_routing_placeopt')).toBeUndefined()
    expect(registry.hasProcess(workspace, '07_route_ecc')).toBe(true)
    expect(registry.hasProcess(workspace, '07_routing_placeopt')).toBe(false)
    expect(registry.status(workspace, '07_routing_placeopt').state).toBeUndefined()

    // Wire edit patches explicitly targeting a different routing directory are rejected
    // both from a directory-launched session and from a canonical session.
    const applyLayoutWireEdits = vi.fn()
    for (const [sessionStep, manifest, patchStep] of [
      ['07_route_ecc', legacyManifest, '07_routing_placeopt'],
      [
        'routing',
        `${workspace}/07_routing_placeopt/output/geometry/geometry.manifest`,
        '07_route_ecc',
      ],
    ] as const) {
      await expect(
        handleWireControl(
          {
            action: 'save',
            command_id: `cross-${sessionStep}`,
            edit_kind: 'wire',
            patch: {
              schema_version: 1,
              units: 'dbu',
              step: patchStep,
              ops: [
                {
                  op: 'add_wire',
                  net: 'clk',
                  domain: 'net',
                  layer: 'M1',
                  points: [
                    [0, 0],
                    [1000, 0],
                  ],
                },
              ],
            },
          },
          {
            bridgeId: `b-cross-${sessionStep}`,
            workspaceHandle: 'ws',
            workspaceRevision: 1,
            geometryManifestPath: manifest,
            step: sessionStep,
            dirty: true,
          },
          { applyLayoutWireEdits },
          vi.fn(),
        ),
      ).rejects.toThrow('Patch step does not match the open snapshot')
    }
    expect(applyLayoutWireEdits).not.toHaveBeenCalled()

    // Status query with expectedStepDirectory selects the ledger-resolved snapshot
    // instead of a dirty secondary routing snapshot.
    expect(
      registry.status(workspace, 'routing', '07_routing_placeopt').state,
    ).toBeUndefined()
    expect(
      registry.status(workspace, 'routing', '07_route_ecc').state?.stepDirectory,
    ).toBe('07_route_ecc')

    // Canonical edit open resolves against the ledger directory instead of reusing 07_route_ecc.
    const sessionCallbacks: ViewerCallbacks[] = []
    const sessions = new ChipViewerSessions({
      createServer: (cb) => {
        sessionCallbacks.push(cb)
        return {
          listen: vi.fn().mockResolvedValue(42002),
          ready: Promise.resolve(true),
          connected: true,
          token: 'tok',
          sendCommand: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(),
        } as never
      },
      isEditActive: () => false,
      isSaving: () => false,
      onState: vi.fn(),
      onSelection: vi.fn(),
      resolveSnapshot: vi.fn(),
      resolveStepDirectory: vi.fn().mockResolvedValue('07_routing_placeopt'),
      launch: vi.fn(),
    })
    const placeoptManifest = `${workspace}/07_routing_placeopt/output/geometry/geometry.manifest`
    for (const [idx, dir] of ['07_route_ecc', '07_routing_placeopt'].entries()) {
      const manifest = `${workspace}/${dir}/output/geometry/geometry.manifest`
      await sessions.processes.start(
        {
          projectPath: workspace,
          step: dir,
          mode: 'edit',
          editDomain: 'routing',
          theme: 'light',
        },
        'edit',
        {
          geometryManifestPath: manifest,
          workspaceStepDirectory: `${workspace}/${dir}`,
          editCommandDirectory: `${workspace}/.edit-s-${idx}`,
          spawned: true,
        },
        { manifest },
      )
      sessionCallbacks[idx]!.onHello({
        type: 'hello',
        protocol_version: 1,
        token: 'tok',
        pid: 4000 + idx,
        mode: 'edit',
        theme: 'light',
        capabilities: ['edit_ipc'],
      })
    }
    const opened = await sessions.open(
      { projectPath: workspace, step: 'routing', mode: 'edit', theme: 'light' },
      'edit',
    )
    expect(opened.spawned).toBe(false)
    expect(opened.geometryManifestPath).toBe(placeoptManifest)
    expect(opened.workspaceStepDirectory).toBe(`${workspace}/07_routing_placeopt`)

    // Desktop-initiated view snapshot switch updates state.stepDirectory and selection.stepDirectory.
    const viewStates: Array<{ step: string; stepDirectory?: string; open: boolean }> = []
    const viewSelections: Array<{ step: string; stepDirectory?: string }> = []
    const viewCallbacks: ViewerCallbacks[] = []
    const ctsManifest = `${workspace}/06_cts_placeopt/output/geometry/geometry.manifest`
    const viewSessions = new ChipViewerSessions({
      createServer: (cb) => {
        viewCallbacks.push(cb)
        return {
          listen: vi.fn().mockResolvedValue(42003),
          ready: Promise.resolve(true),
          connected: true,
          token: 'tok',
          sendCommand: vi.fn().mockResolvedValue(undefined),
          close: vi.fn(),
        } as never
      },
      isEditActive: () => false,
      isSaving: () => false,
      onState: (e) => viewStates.push(e),
      onSelection: (e) => viewSelections.push(e),
      resolveSnapshot: vi.fn().mockResolvedValue({
        paths: { manifest: ctsManifest },
        result: {
          spawned: false,
          geometryManifestPath: ctsManifest,
          workspaceStepDirectory: `${workspace}/06_cts_placeopt`,
        },
      }),
      launch: vi.fn(),
    })
    const placeManifest = `${workspace}/05_placement_placeopt/output/geometry/geometry.manifest`
    await viewSessions.processes.start(
      {
        projectPath: workspace,
        step: '05_placement_placeopt',
        mode: 'view',
        theme: 'light',
      },
      'view',
      {
        geometryManifestPath: placeManifest,
        workspaceStepDirectory: `${workspace}/05_placement_placeopt`,
        spawned: true,
      },
      { manifest: placeManifest },
    )
    viewCallbacks[0]!.onHello({
      type: 'hello',
      protocol_version: 1,
      token: 'tok',
      pid: 4100,
      mode: 'view',
      theme: 'light',
      capabilities: ['switch_step'],
    })
    await viewSessions.open(
      { projectPath: workspace, step: '06_cts_placeopt', mode: 'view', theme: 'light' },
      'view',
    )
    viewCallbacks[0]!.onSelectionChanged({
      shape_id: 1,
      layer_id: 1,
      layer_name: 'M1',
      instance_name: null,
      net_name: 'clk',
      pin_name: null,
      bbox: [0, 0, 10, 10],
    })
    expect(viewStates.at(-1)?.stepDirectory).toBe('06_cts_placeopt')
    expect(viewSelections.at(-1)?.stepDirectory).toBe('06_cts_placeopt')
  })
})
