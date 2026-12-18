import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { expect, it, vi } from 'vitest'
import type { ChipViewerHello, ChipViewerWireState } from '@ecos-studio/shared'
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
  it(`loads the real geometry and completes the unified native session requested as ${mode} over authenticated IPC`, async () => {
    const fixture = await macroViewerFixture('native-ipc-' + mode)
    const { workspaceDir, binaries, step, outDir } = fixture
    let child: ChildProcess | undefined
    let accessibility: Awaited<ReturnType<typeof startViewerAccessibility>> | undefined
    let service: ChipViewerService | undefined
    try {
      await access(binaries.viewer, constants.X_OK)
      const env = {
        ...process.env,
        ECOS_CHIP_VIEWER_BIN: binaries.viewer,
        ECOS_RENDER_MODE: 'software',
        PATH: dirname(binaries.ecc) + ':' + process.env.PATH,
        XDG_RUNTIME_DIR: join(outDir, 'runtime'),
        HOME: outDir,
      }
      await mkdir(env.XDG_RUNTIME_DIR, { recursive: true, mode: 0o700 })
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
        mode: 'edit',
        pid: child!.pid,
        protocol_version: 1,
        capabilities: expect.arrayContaining(['resume_flow']),
      })
      expect(await server!.ready).toBe(true)
      if (mode === 'view') {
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
        await closeNativeWindow(child!.pid!)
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
        const commands = opened.editCommandDirectory!
        const results = opened.editResultDirectory!
        await publishViewerCommand(commands, 'command-1.json', {
          command_id: 1,
          expected_version: 0,
          shape_id: shapeId,
          op: 'move_shape',
          instance_name: 'u_sram_0',
          orient: 'R0',
          placement_status: 'fixed',
          requested_bbox: { lx: 5000, ly: 18000, hx: 9000, hy: 26000 },
        })
        await expect
          .poll(
            async () =>
              JSON.parse(await readFile(join(results, 'result-1.json'), 'utf8')).status,
          )
          .toBe('accepted')
        await expect(probe()).rejects.toMatchObject({ code: 'CHIP_VIEWER_EDIT_ACTIVE' })
        await publishViewerCommand(commands, 'control-discard-2.json', {
          action: 'discard',
          command_id: 2,
        })
        await expect.poll(() => viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        await activateNativeResume(child!.pid!, env)
        await expect
          .poll(() => resumes)
          .toContainEqual({ workspacePath: workspaceDir, step })
        await expect.poll(() => viewer.isLayoutEditActive(workspaceDir)).toBe(false)
        expect(await probe()).toBe(true)
      }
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
for (const mode of ['view', 'edit'] as const) {
  it(`checks the ECCDB command bridge and run protection in ${mode} mode`, async () => {
    const fixture = await macroViewerFixture('native-bridge-' + mode)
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
      service = new ChipViewerService({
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
      const request = { projectPath: workspaceDir, step, mode }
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
        await vi.waitFor(() => closeNativeWindow(processId), { timeout: 15000 })
        await expect.poll(() => child!.exitCode, { timeout: 10000 }).toBe(0)
      } else {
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
