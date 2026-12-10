import { expect, it, vi } from 'vitest'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { mkdir, readFile, readdir, readlink, writeFile } from 'node:fs/promises'
import { parse } from 'smol-toml'
import { launchE2EApp, type E2EApp } from './support/launch'
import {
  openWorkspaceInUi,
  registerWorkspaceRoot,
  runWorkspaceStep,
  waitToolchainReady,
} from './support/journey'
import {
  macroViewerFixture,
  activateNativeResume,
  closeNativeWindow,
  startViewerAccessibility,
  publishViewerCommand,
  type MacroFixture,
} from './support/macroViewerFixture'

async function viewerPids(fixture: MacroFixture) {
  const pids: number[] = []
  for (const entry of await readdir('/proc')) {
    if (!/^\d+$/.test(entry)) continue
    const proc = join('/proc', entry)
    const argv = (await readFile(join(proc, 'cmdline'), 'utf8').catch(() => '')).split(
      '\0',
    )
    if (
      !argv.some(
        (arg) =>
          arg === fixture.manifestPath ||
          arg === fixture.workspaceDir ||
          arg.startsWith(fixture.workspaceDir + '/'),
      )
    )
      continue
    const executable = await readlink(join(proc, 'exe')).catch(() => '')
    if (
      basename(executable) === 'chip-viewer-native' ||
      argv.some((arg) => basename(arg) === 'chip-viewer-native-wrapper.sh')
    )
      pids.push(Number(entry))
  }
  return pids
}

async function terminateViewers(fixture: MacroFixture) {
  for (const pid of await viewerPids(fixture)) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
  }
  await expect.poll(() => viewerPids(fixture)).toEqual([])
}

async function runToGate(app: Pick<E2EApp, 'page'>, fixture: MacroFixture) {
  const session = await app.page.evaluate(async (directory) => {
    const api = window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
    return (await api.productCommands.execute({
      command: 'workspace.open',
      payload: { directory },
    })) as import('@ecos-studio/shared').EccWorkspaceOpenResult
  }, fixture.workspaceDir)
  const terminal = await runWorkspaceStep(
    app.page,
    { ...fixture, workspaceHandle: session.workspaceHandle },
    'macro_placement',
    60000,
  )
  expect(terminal.state).toBe('interrupted')
  const projection = await app.page.evaluate(() =>
    window.ecosDesktop.ecc.runtime.operationProjection(),
  )
  expect(projection.outcomes).toContainEqual(
    expect.objectContaining({
      operationId: terminal.operationId,
      workspaceDirectory: fixture.workspaceDir,
      state: 'interrupted',
    }),
  )
}

async function withWorkbench(
  name: string,
  count: 0 | 2,
  test: (
    fixture: MacroFixture,
    app: E2EApp,
    trace: () => Promise<string[][]>,
    viewerEnv: NodeJS.ProcessEnv,
  ) => Promise<void>,
) {
  const fixture = await macroViewerFixture(name, count)
  let app: E2EApp | undefined
  let accessibility: Awaited<ReturnType<typeof startViewerAccessibility>> | undefined
  try {
    // Record argv and exec the selected ECC unchanged, inheriting stdin. This
    // distinguishes a real macro import from a direct parameter or TCL write.
    const bin = join(fixture.outDir, 'trace-bin')
    const log = join(fixture.projectRoot, 'ecc-argv.jsonl')
    await mkdir(bin, { recursive: true })
    await writeFile(
      join(bin, 'ecc'),
      `#!/usr/bin/python3
import json, os, sys
with open(${JSON.stringify(log)}, "a") as out:
    out.write(json.dumps(sys.argv[1:]) + "\\n")
binary = ${JSON.stringify(fixture.binaries.ecc)}
os.execv(binary, [binary, *sys.argv[1:]])
`,
      { mode: 0o755 },
    )
    if (name === 'manual-macro-save')
      accessibility = await startViewerAccessibility(fixture.outDir)
    const viewerEnv = { ...process.env, DBUS_SESSION_BUS_ADDRESS: accessibility?.address }
    app = await launchE2EApp(fixture.outDir, {
      adjustEnv(env) {
        if (accessibility) env.DBUS_SESSION_BUS_ADDRESS = accessibility.address
        // The unpackaged app invokes the repository's Cargo build-only probe.
        env.RUSTUP_HOME ??= join(homedir(), '.rustup')
        env.CARGO_HOME ??= join(homedir(), '.cargo')
        env.ECOS_RENDER_MODE = 'software'
        env.ECOS_ECC_BIN_DIR = bin
        env.PATH = bin + ':' + env.PATH
      },
    })
    await waitToolchainReady(app.page)
    await registerWorkspaceRoot(app.page, fixture.workspaceDir)
    await openWorkspaceInUi(app.page, fixture)
    await app.page.locator('.wb-macro-gate-banner').waitFor({ timeout: 30000 })
    await test(
      fixture,
      app,
      async () =>
        (await readFile(log, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as string[]),
      viewerEnv,
    )
  } finally {
    try {
      // The native viewer inherits Electron's stdio and can keep close() waiting.
      try {
        await terminateViewers(fixture)
      } finally {
        await app?.close()
      }
    } finally {
      await terminateViewers(fixture)
      await accessibility?.close()
      await fixture.cleanup()
    }
  }
}

it('prioritizes manual placement over an interrupted run and offers Edit Macros for both steps', async () => {
  await withWorkbench('manual-macro-blocked', 2, async (fixture, { page }) => {
    await runToGate({ page }, fixture)
    const waiting = 'Awaiting manual macro placement'
    await page
      .locator('.wb-macro-gate-banner')
      .getByText(waiting, { exact: true })
      .waitFor()
    expect(
      await page.getByRole('status').getByText('Run stopped', { exact: true }).count(),
    ).toBe(0)
    const header = page.locator('.workbench-header')
    await header.getByRole('button', { name: 'Resume', exact: true }).waitFor()
    expect(
      await header
        .locator('.wb-pill')
        .filter({ hasText: /\b(stopped|interrupted)\b/i })
        .count(),
    ).toBe(0)
    expect(await page.getByText('Floorplan & Layout', { exact: true }).count()).toBe(0)
    for (const [step, status] of [
      ['macro_placement', 'failed'],
      ['pre_floorplan', 'succeeded'],
    ]) {
      const card = page.locator(`.flow-step-card[data-step="${step}"]`)
      expect(await card.getAttribute('data-status')).toBe(status)
      await card.click()
      const drawer = page.locator('.step-inspector-drawer')
      await drawer.getByRole('button', { name: 'Step actions' }).click()
      const edit = drawer.locator('button.wb-primary').filter({ hasText: /Edit Macros/i })
      await edit.waitFor()
      await expect.poll(() => edit.isEnabled(), { timeout: 30000 }).toBe(true)
      await drawer.getByRole('button', { name: 'Close', exact: true }).click()
    }
    const request = {
      projectPath: fixture.workspaceDir,
      step: fixture.step,
      mode: 'edit' as const,
      includeWorkspaceState: true,
    }
    const viewerStatus = () =>
      page.evaluate(
        (request) =>
          (
            window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
          ).chipViewer.isOpen(request),
        request,
      )
    await expect
      .poll(viewerStatus, { timeout: 30000 })
      .toMatchObject({ open: true, state: { mode: 'edit' } })
    const pids = await viewerPids(fixture)
    expect(pids).toHaveLength(1)
    await vi.waitFor(() => closeNativeWindow(pids[0]!), { timeout: 10000 })
    await expect.poll(() => viewerPids(fixture), { timeout: 10000 }).toEqual([])
    await expect.poll(viewerStatus).toMatchObject({ open: false })
  })
})

it('saves both staged placements through ECC and resumes from the released workspace', async () => {
  await withWorkbench(
    'manual-macro-save',
    2,
    async (fixture, { page }, trace, viewerEnv) => {
      const opened = await page.evaluate(
        (request) =>
          (
            window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
          ).chipViewer.open(request),
        { projectPath: fixture.workspaceDir, step: fixture.step, mode: 'edit' as const },
      )
      expect(opened.macroStaging).toMatchObject({ enabled: true })
      const results = opened.editResultDirectory!
      const commands = opened.editCommandDirectory!
      async function result(file: string) {
        const path = join(results, file)
        await expect
          .poll(() => readFile(path, 'utf8').then(Boolean, () => false), {
            timeout: 30000,
          })
          .toBe(true)
        return JSON.parse(await readFile(path, 'utf8'))
      }
      const placements = [
        { instance: 'u_sram_0', x: 5, y: 18, orientation: 'R0' },
        { instance: 'u_sram_1', x: 24, y: 30, orientation: 'MY' },
      ]
      for (const [index, placement] of placements.entries()) {
        const id = index + 1
        const target = {
          workspacePath: fixture.workspaceDir,
          step: fixture.step,
          kind: 'instance' as const,
          name: placement.instance,
          raiseWindow: false,
        }
        await page.evaluate(
          (target) =>
            (
              window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
            ).chipViewer.focusTarget(target),
          target,
        )
        const shapeId = await vi.waitFor(
          async () => {
            const status = await page.evaluate(
              (request) =>
                (
                  window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
                ).chipViewer.isOpen(request),
              {
                projectPath: fixture.workspaceDir,
                step: fixture.step,
                includeWorkspaceState: true,
              },
            )
            expect(status.selection?.instanceName).toBe(placement.instance)
            expect(typeof status.selection?.shapeId).toBe('number')
            return status.selection!.shapeId!
          },
          { timeout: 10000 },
        )
        const lx = placement.x * 1000,
          ly = placement.y * 1000
        await publishViewerCommand(commands, `command-${id}.json`, {
          command_id: id,
          expected_version: 0,
          shape_id: shapeId,
          op: 'move_shape',
          instance_name: placement.instance,
          orient: placement.orientation,
          placement_status: 'fixed',
          requested_bbox: { lx, ly, hx: lx + 4000, hy: ly + 8000 },
        })
        expect(await result(`result-${id}.json`)).toMatchObject({ status: 'accepted' })
      }
      await publishViewerCommand(commands, 'control-save-3.json', {
        action: 'save',
        command_id: 3,
      })
      expect(await result('control-result-save-3.json')).toMatchObject({
        accepted: true,
        message: 'macro placements saved (2 macros)',
      })
      const args = (await trace()).find(
        (args) => args.slice(0, 3).join(' ') === 'macro import -',
      )
      expect(args).toBeDefined()
      expect(args).not.toContain('--commit-step-output')
      expect(parse(await readFile(fixture.paramsPath, 'utf8'))).toMatchObject({
        params: { macro: { manual_placement: true, placements } },
      })
      const tcl = await readFile(
        join(fixture.workspaceDir, 'config/macro_location.tcl'),
        'utf8',
      )
      for (const p of placements)
        expect(tcl.split('\n')).toContain(
          `placeInstance ${p.instance} ${p.x} ${p.y} ${p.orientation}`,
        )
      const [pid] = await viewerPids(fixture)
      expect(pid).toBeDefined()
      await activateNativeResume(pid!, viewerEnv)
      await expect.poll(() => viewerPids(fixture)).toEqual([])
      await expect
        .poll(
          async () =>
            (await trace()).some(
              (args) =>
                args.includes('run') &&
                args.includes('--resume') &&
                args.includes('--run-id') &&
                (args.includes(fixture.workspaceDir) ||
                  args.includes(basename(fixture.workspaceDir))),
            ),
          { timeout: 30000 },
        )
        .toBe(true)
      await expect
        .poll(
          async () => {
            const flow = JSON.parse(
              await readFile(join(fixture.workspaceDir, 'home/flow.json'), 'utf8'),
            ) as { steps: { name: string; state: string }[] }
            return flow.steps.find((step) => step.name === 'macro_placement')?.state
          },
          { timeout: 60000 },
        )
        .toBe('Success')
      await page
        .locator('.flow-step-card[data-step="macro_placement"][data-status="succeeded"]')
        .waitFor({ timeout: 30000 })
    },
  )
})

it('opens a gated zero-macro workspace without launching an edit window', async () => {
  await withWorkbench('manual-macro-empty', 0, async (fixture, { page }) => {
    await runToGate({ page }, fixture)
    await page
      .locator('.wb-macro-gate-banner')
      .getByText(/No hard macros detected/)
      .waitFor({ timeout: 30000 })
    const status = await page.evaluate(
      (request) =>
        (
          window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
        ).chipViewer.isOpen(request),
      {
        projectPath: fixture.workspaceDir,
        step: fixture.step,
        mode: 'edit' as const,
        includeWorkspaceState: true,
      },
    )
    expect(status.open).toBe(false)
    expect(await viewerPids(fixture)).toEqual([])
  })
})
