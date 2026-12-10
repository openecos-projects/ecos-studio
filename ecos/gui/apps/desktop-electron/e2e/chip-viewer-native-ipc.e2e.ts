import { spawn, type ChildProcess } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { once } from 'node:events'
import { expect, it } from 'vitest'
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
        capabilities: expect.arrayContaining(['resume_flow', 'compare_manifest']),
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
        await server!.sendCommand({
          type: 'set_compare_manifest',
          manifest: join(workspaceDir, 'defview/output/geometry/geometry.manifest'),
        })
        await expect.poll(() => state?.compare_active).toBe(true)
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
      if (child && child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit')
        child.kill('SIGKILL')
        await exit
      }
      await service?.dispose()
      await accessibility?.close()
      await fixture.cleanup()
    }
  })
}
