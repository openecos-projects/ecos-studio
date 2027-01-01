import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import type {
  ChipViewerBoundingBox,
  ChipViewerHello,
  ChipViewerWireState,
} from '@ecos-studio/shared'
import { ChipViewerService } from '../electron/services/chipViewerService'
import { WorkspaceResourceService } from '../electron/services/workspaceResourceService'
import { authorizePathWithinProjectRoot } from '../electron/services/projectScopeService'
import { ChipViewerIpcServer } from '../electron/services/chipViewer/chipViewerIpcServer'
import { executeChipViewerProtectedRun } from '../electron/services/chipViewer/chipViewerRunExecution'
import {
  activateNativeResume,
  publishViewerCommand,
  closeNativeWindow,
  startViewerAccessibility,
  macroViewerFixture,
} from './support/macroViewerFixture'

async function stopViewer(child?: ChildProcess) {
  // A failed spawn has no PID and does not emit an exit event.
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  if (child.kill('SIGKILL')) {
    await once(child, 'exit', { signal: AbortSignal.timeout(10000) })
  }
}

for (const mode of ['view', 'edit'] as const) {
  it(`loads the real geometry and controls the native session in ${mode} over authenticated IPC`, async () => {
    const fixture = await macroViewerFixture('native-ipc-' + mode)
    const { workspaceDir, binaries, step, outDir } = fixture
    let child: ChildProcess | undefined
    let accessibility: Awaited<ReturnType<typeof startViewerAccessibility>> | undefined
    let service: ChipViewerService | undefined
    try {
      await access(binaries.viewer, constants.X_OK)
      const runtimeDir = join(outDir, 'runtime')
      const env: NodeJS.ProcessEnv = {
        ...process.env,
        ECOS_CHIP_VIEWER_BIN: binaries.viewer,
        ECOS_RENDER_MODE: 'software',
        ECOS_WINDOW_BACKEND: 'x11',
        PATH: dirname(binaries.ecc) + ':' + process.env.PATH,
        XDG_RUNTIME_DIR: runtimeDir,
        HOME: outDir,
      }
      delete env.WAYLAND_DISPLAY
      delete env.WAYLAND_SOCKET
      await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
      if (mode === 'edit') {
        accessibility = await startViewerAccessibility(outDir)
        Object.assign(env, { DBUS_SESSION_BUS_ADDRESS: accessibility.address })
      }
      let hello: ChipViewerHello | undefined
      let state: ChipViewerWireState | undefined
      let server: ChipViewerIpcServer | undefined
      const resources = new WorkspaceResourceService({
        projectScopeProvider: {
          getProjectRoot: async () => workspaceDir,
          requestProjectPathAccess: (path) =>
            authorizePathWithinProjectRoot(path, workspaceDir),
        },
      })
      service = new ChipViewerService({
        appPath: outDir,
        cwd: outDir,
        isPackaged: true,
        env,
        viewerLogDirectory: outDir,
        workspaceResourceService: resources,
        layoutEditRuntime: fixture.service,
        createViewerIpcServer(callbacks) {
          server = new ChipViewerIpcServer({
            ...callbacks,
            onHello(event) {
              hello = event
              callbacks.onHello(event)
            },
            onStateChanged(event) {
              state = event
              callbacks.onStateChanged(event)
            },
          })
          return server
        },
        spawnProcess(file, args, options) {
          expect(file).toBe(binaries.viewer)
          child = spawn(file, args, options)
          return child
        },
      })
      const resumes: unknown[] = []
      service.onResumeFlow = (event) => resumes.push(event)
      const opened = await service.open({ projectPath: workspaceDir, step, mode })
      expect(opened.geometryManifestPath).toBe(fixture.manifestPath)
      expect(opened.spawned).toBe(true)
      await expect
        .poll(() => state?.snapshot_epoch, { timeout: 20000 })
        .toBeGreaterThan(0)
      expect(hello).toMatchObject({
        mode,
        pid: child!.pid,
        protocol_version: 1,
        capabilities: expect.arrayContaining(['resume_flow']),
      })
      expect(await server!.ready).toBe(true)
      await service.setTheme('light')
      await expect.poll(() => state?.theme).toBe('light')
      const initialEpoch = state!.snapshot_epoch
      const requested_bbox: ChipViewerBoundingBox = [5000, 18000, 9000, 26000]
      const initialBox = [10000, 10000, 14000, 18000]
      const baseline = await readFile(fixture.manifestPath)
      if (mode === 'view') {
        expect(opened.editCommandDirectory).toBeUndefined()
        await expect(
          server!.sendCommand({
            type: 'move_shape',
            shape_id: 0,
            instance_name: 'u_sram_0',
            requested_bbox,
            expected_epoch: initialEpoch,
            expected_version: 0,
          }),
        ).rejects.toThrow('Macro editing is not active')
        await server!.sendCommand({
          type: 'switch_step',
          step,
          manifest_path: fixture.manifestPath,
        })
        await server!.sendCommand({
          type: 'focus_target',
          kind: 'bbox',
          bbox: [10000, 10000, 14000, 18000],
        })
        await server!.sendCommand({
          type: 'set_overlay',
          kind: 'density',
          enabled: false,
        })
        const switched = await service.open({
          projectPath: workspaceDir,
          step: 'defview',
          mode,
        })
        expect(switched).toMatchObject({
          spawned: false,
          geometryManifestPath: join(workspaceDir, 'defview', 'output', 'design.edb'),
        })
        expect(state?.manifest_path).toBe(switched.geometryManifestPath)
        expect(state?.snapshot_epoch).toBeGreaterThan(initialEpoch)
        expect(await service.isOpen({ projectPath: workspaceDir, step })).toMatchObject({
          open: false,
        })
        const returned = await service.open({ projectPath: workspaceDir, step, mode })
        expect(returned).toMatchObject({
          spawned: false,
          geometryManifestPath: fixture.manifestPath,
        })
        expect(state?.manifest_path).toBe(fixture.manifestPath)
        await vi.waitFor(() => closeNativeWindow(child!.pid!), { timeout: 10000 })
      } else {
        expect(opened.macroStaging).toMatchObject({ enabled: true })
        const viewer = service
        const probe = () =>
          executeChipViewerProtectedRun(
            viewer,
            { workspacePath: workspaceDir, workspaceHandle: fixture.workspaceHandle },
            async () => true,
          )
        expect(viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        await expect(probe()).resolves.toBe(true)
        await expect.poll(() => state?.snapshot_epoch).toBeGreaterThan(initialEpoch)
        await expect(
          server!.sendCommand({
            type: 'switch_step',
            step: 'routing',
            manifest_path: fixture.manifestPath,
          }),
        ).rejects.toThrow('Cannot change snapshots')
        await viewer.focusTarget({
          workspacePath: workspaceDir,
          step,
          kind: 'instance',
          name: 'u_sram_0',
          raiseWindow: false,
        })
        const selection = () =>
          viewer
            .isOpen({ projectPath: workspaceDir, step, includeWorkspaceState: true })
            .then((status) => status.selection)
        await expect
          .poll(selection)
          .toMatchObject({ instanceName: 'u_sram_0', shapeId: expect.any(Number) })
        const shapeId = (await selection())!.shapeId!
        expect((await selection())?.bbox).toEqual(initialBox)
        const version = () => ({
          expected_epoch: state!.snapshot_epoch,
          expected_version: state!.revision!,
        })
        const move = {
          type: 'move_shape' as const,
          ...version(),
          shape_id: shapeId,
          instance_name: 'u_sram_0',
          requested_bbox,
        }
        await expect(
          server!.sendCommand({ ...move, instance_name: 'u_sram_1' }),
        ).rejects.toThrow('does not match the requested shape')
        await expect(
          server!.sendCommand({ ...move, expected_epoch: initialEpoch }),
        ).rejects.toThrow('snapshot or edit revision changed')
        expect((await selection())?.bbox).toEqual(initialBox)
        await server!.sendCommand(move)
        await expect
          .poll(selection)
          .toMatchObject({ instanceName: 'u_sram_0', bbox: requested_bbox })
        await expect.poll(() => state?.dirty).toBe(true)
        await expect(server!.sendCommand(move)).rejects.toThrow(
          'snapshot or edit revision changed',
        )
        await expect(probe()).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        await server!.sendCommand({ type: 'discard_edits', ...version() })
        await expect.poll(() => viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        await viewer.focusTarget({
          workspacePath: workspaceDir,
          step,
          kind: 'instance',
          name: 'u_sram_0',
          raiseWindow: false,
        })
        await expect
          .poll(selection)
          .toMatchObject({ instanceName: 'u_sram_0', bbox: initialBox })
        expect(await readFile(fixture.manifestPath)).toEqual(baseline)
        await activateNativeResume(child!.pid!, env)
        await expect
          .poll(() => resumes)
          .toContainEqual({ workspacePath: workspaceDir, step })
        await expect.poll(() => viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        expect(await probe()).toBe(true)
      }
      expect(await readFile(fixture.manifestPath)).toEqual(baseline)
      await expect.poll(() => child!.exitCode, { timeout: 10000 }).toBe(0)
      expect(server!.connected).toBe(false)
    } finally {
      try {
        await stopViewer(child)
      } finally {
        try {
          await service?.dispose()
        } finally {
          try {
            await accessibility?.close()
          } finally {
            await fixture.cleanup()
          }
        }
      }
    }
  })
}

// File commands and authenticated live IPC are separate contracts. Keep the
// session checks above even when the ECCDB command bridge passes.
for (const scenario of ['view', 'view after refresh', 'edit'] as const) {
  const mode = scenario === 'edit' ? 'edit' : 'view'
  it(`checks the ECCDB command bridge and run protection in ${scenario} mode`, async () => {
    const fixture = await macroViewerFixture(
      'native-bridge-' + scenario.replaceAll(' ', '-'),
    )
    const { workspaceDir, binaries, step, outDir, manifestPath } = fixture
    let service: ChipViewerService | undefined
    let child: ChildProcess | undefined
    try {
      const runtime = join(outDir, 'runtime')
      await mkdir(runtime, { mode: 0o700 })
      const workspaceResourceService = new WorkspaceResourceService({
        projectScopeProvider: {
          getProjectRoot: async () => workspaceDir,
          requestProjectPathAccess: (path) =>
            authorizePathWithinProjectRoot(path, workspaceDir),
        },
      })
      let bridgeSocket: ChipViewerIpcServer | undefined
      service = new ChipViewerService({
        createViewerIpcServer(callbacks) {
          bridgeSocket = new ChipViewerIpcServer(callbacks)
          return bridgeSocket
        },
        appPath: outDir,
        cwd: outDir,
        isPackaged: true,
        env: {
          ...process.env,
          ECOS_CHIP_VIEWER_BIN: binaries.viewer,
          ECOS_RENDER_MODE: 'software',
          XDG_RUNTIME_DIR: runtime,
          HOME: outDir,
        },
        viewerLogDirectory: outDir,
        workspaceResourceService,
        layoutEditRuntime: fixture.service,
        spawnProcess(file, args, options) {
          expect(file).toBe(binaries.viewer)
          expect(args).toContain(manifestPath)
          expect(args.includes('--edit-command-dir')).toBe(mode === 'edit')
          child = spawn(file, args, options)
          return child
        },
      })
      const viewer = service
      const probe = () =>
        executeChipViewerProtectedRun(
          viewer,
          { workspacePath: workspaceDir, workspaceHandle: fixture.workspaceHandle },
          async () => true,
        )
      const request = { projectPath: workspaceDir, step, mode } as const
      const before = await readFile(manifestPath)
      const opened = await viewer.open(request)
      expect(opened.geometryManifestPath).toBe(manifestPath)
      expect(opened.spawned).toBe(true)
      expect(await viewer.isOpen(request)).toMatchObject({ open: true })
      const processId = child!.pid!
      if (mode === 'view') {
        expect(opened.editCommandDirectory).toBeUndefined()
        expect(opened.editResultDirectory).toBeUndefined()
        await expect(probe()).resolves.toBe(true)
        if (scenario === 'view after refresh') {
          // A run can finish before the first frame. Verify that the
          // deferred refresh actually installs a newer snapshot.
          await vi.waitFor(
            async () => {
              const { state } = await viewer.isOpen({
                ...request,
                includeWorkspaceState: true,
              })
              expect(state).toMatchObject({
                open: true,
                mode: 'view',
                snapshotUpdating: false,
                busy: false,
              })
              expect(state!.snapshotEpoch).toBeGreaterThan(1)
            },
            { timeout: 20000, interval: 100 },
          )
        }
        await vi.waitFor(() => closeNativeWindow(processId), { timeout: 15000 })
        await expect.poll(() => child!.exitCode, { timeout: 10000 }).toBe(0)
      } else {
        // Lose live IPC deliberately. A detached edit process retains the
        // file bridge and must prevent runs even after a discard receipt.
        expect(await bridgeSocket!.ready).toBe(true)
        await expect.poll(() => viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        bridgeSocket!.close()
        const commands = opened.editCommandDirectory!
        const results = opened.editResultDirectory!
        expect(opened.macroStaging).toMatchObject({ enabled: true })
        await expect(probe()).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        for (const [id, action] of [
          [1, 'save'],
          [2, 'discard'],
        ] as const) {
          await publishViewerCommand(commands, `control-${action}-${id}.json`, {
            action,
            command_id: id,
            ...(action === 'save' ? { native_routes: true } : {}),
          })
          const result = join(results, `control-result-${action}-${id}.json`)
          await expect
            .poll(
              () =>
                readFile(result, 'utf8')
                  .then(JSON.parse)
                  .catch(() => undefined),
              { timeout: 30000 },
            )
            .toMatchObject({
              action,
              command_id: id,
              accepted: action === 'discard',
              ...(action === 'save'
                ? {
                    message: expect.stringContaining('does not match this layout domain'),
                  }
                : { geometry_manifest_path: manifestPath }),
            })
          expect(await readFile(manifestPath)).toEqual(before)
        }
        // The file bridge holds the workspace until its native process exits.
        await expect(probe()).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        await stopViewer(child)
        expect(child!.signalCode).toBe('SIGKILL')
      }
      await expect
        .poll(() => viewer.isOpen(request), { timeout: 10000 })
        .toMatchObject({ open: false })
      await expect(probe()).resolves.toBe(true)
      expect(await readFile(manifestPath)).toEqual(before)
    } finally {
      try {
        await stopViewer(child)
      } finally {
        try {
          await service?.dispose()
        } finally {
          await fixture.cleanup()
        }
      }
    }
  })
}
