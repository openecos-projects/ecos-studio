import { expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { basename, dirname, join } from 'node:path'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { viewerPids, terminateViewers } from './support/nativeViewerProcesses'
import { parse } from 'smol-toml'
import { launchE2EApp, repoRoot, type E2EApp } from './support/launch'
import {
  openWorkspaceInUi,
  registerWorkspaceRoot,
  runWorkspaceStep,
  waitToolchainReady,
} from './support/journey'
import {
  macroViewerFixture,
  closeNativeWindow,
  publishViewerCommand,
  type MacroFixture,
} from './support/macroViewerFixture'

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
  ) => Promise<void>,
) {
  const fixture = await macroViewerFixture(name, count)
  let app: E2EApp | undefined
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
    app = await launchE2EApp(fixture.outDir, {
      standaloneViewer: true,
      adjustEnv(env) {
        env.ECOS_RENDER_MODE = 'software'
        env.ECOS_ECC_BIN_DIR = bin
        env.ECOS_CHIP_VIEWER_BIN = fixture.binaries.viewer
        env.PATH = bin + ':' + env.PATH
      },
    })
    await waitToolchainReady(app.page)
    await registerWorkspaceRoot(app.page, fixture.workspaceDir)
    await openWorkspaceInUi(app.page, fixture)
    await app.page
      .locator('.workbench-header')
      .getByRole('button', { name: 'Awaiting Macros' })
      .waitFor({ timeout: 30000 })
    await test(fixture, app, async () =>
      (await readFile(log, 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as string[]),
    )
  } finally {
    try {
      // The native viewer inherits Electron's stdio and can keep close() waiting.
      try {
        await terminateViewers(fixture.workspaceDir)
      } finally {
        await app?.close()
      }
    } finally {
      await terminateViewers(fixture.workspaceDir)
      await fixture.cleanup()
    }
  }
}

async function closeEditor(page: E2EApp['page'], fixture: MacroFixture, step: string) {
  const status = (includeWorkspaceState: boolean) =>
    page.evaluate(
      (r) =>
        (
          window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
        ).chipViewer.isOpen(r),
      { projectPath: fixture.workspaceDir, step, includeWorkspaceState },
    )
  // A pending launch already counts as open. Wait for the first native snapshot
  // and the workbench startup check before sending WM_DELETE_WINDOW.
  const opening = page.locator('.chip-viewer-opening-status.is-opening')
  await vi.waitFor(
    async () => {
      const { state } = await status(true)
      expect(state).toMatchObject({ open: true, mode: 'edit', busy: false })
      expect(state?.snapshotEpoch).toBeGreaterThan(0)
      expect(await opening.count()).toBe(0)
    },
    { timeout: 30000 },
  )
  const pids = () => viewerPids(fixture.workspaceDir)
  await expect.poll(pids, { timeout: 30000 }).toHaveLength(1)
  const [pid] = await pids()
  const argv = (await readFile(`/proc/${pid}/cmdline`, 'utf8')).split('\0')
  expect(argv[argv.indexOf('--mode') + 1]).toBe('edit')
  expect(argv[argv.indexOf('--eccdb') + 1]).toBe(fixture.manifestPath)
  expect(argv).toContain('--edit-command-dir')
  expect(argv[argv.indexOf('--macro-staging-file') + 1]).toBe(
    join(argv[argv.indexOf('--edit-command-dir') + 1]!, 'saved-macro-origins.json'),
  )
  let closeDelivered = false
  await expect
    .poll(
      async () => {
        const alive = await pids()
        if (!alive.length) return alive
        try {
          await closeNativeWindow(pid!)
          closeDelivered = true
        } catch {
          // Retry until the window accepts WM_DELETE_WINDOW.
        }
        return alive
      },
      { timeout: 30000, interval: 250 },
    )
    .toEqual([])
  expect(closeDelivered).toBe(true)
  await expect
    .poll(() => status(false), { timeout: 30000 })
    .toMatchObject({ open: false })
}

async function nativePlacements(
  source: string,
  commands: string | null,
  action: 'move' | 'reload' | 'published',
) {
  const examples = process.env.ECOS_E2E_STAGE_ROUTE_BIN
    ? dirname(process.env.ECOS_E2E_STAGE_ROUTE_BIN)
    : join(
        process.env.CARGO_TARGET_DIR || join(repoRoot, 'ecos/chip-viewer/target'),
        'release/examples',
      )
  const env = { ...process.env }
  if (env.ECCDB_BUILD_DIR)
    env.LD_LIBRARY_PATH = [env.ECCDB_BUILD_DIR, env.LD_LIBRARY_PATH]
      .filter(Boolean)
      .join(':')
  const { stdout } = await promisify(execFile)(
    join(examples, 'stage_macros'),
    [source, commands ? join(commands, 'saved-macro-origins.json') : '-', action],
    { env },
  )
  return JSON.parse(stdout)
}

it('prioritizes manual placement over an interrupted run and offers one Open Chip Viewer action for both steps', async () => {
  await withWorkbench('manual-macro-blocked', 2, async (fixture, { page }) => {
    await runToGate({ page }, fixture)
    const header = page.locator('.workbench-header')
    await header.getByRole('button', { name: 'Awaiting Macros' }).waitFor()
    await header.getByRole('button', { name: 'Resume', exact: true }).waitFor()
    expect(
      await header
        .locator('.wb-pill')
        .filter({ hasText: /\b(stopped|interrupted)\b/i })
        .count(),
    ).toBe(0)
    expect(await page.getByText('Floorplan & Layout', { exact: true }).count()).toBe(0)
    // Finish the automatic launch before testing each explicit entry point.
    await closeEditor(page, fixture, 'preFloorplan')
    for (const [step, status] of [
      ['macro_placement', 'failed'],
      ['pre_floorplan', 'succeeded'],
    ]) {
      const card = page.locator(`.flow-step-card[data-step="${step}"]`)
      expect(await card.getAttribute('data-status')).toBe(status)
      await card.click()
      const drawer = page.locator('.step-inspector-drawer')
      await drawer.getByRole('button', { name: 'Step actions' }).click()
      const edit = drawer.getByRole('button', { name: 'Open Chip Viewer', exact: true })
      expect(await drawer.getByRole('button', { name: /Edit Macros/i }).count()).toBe(0)
      await edit.waitFor()
      await expect.poll(() => edit.isEnabled(), { timeout: 30000 }).toBe(true)
      expect(await edit.count()).toBe(1)
      await edit.click()
      await drawer.getByRole('button', { name: 'Close', exact: true }).click()
      await closeEditor(page, fixture, 'preFloorplan')
    }
  })
})

it('saves both staged placements through ECC and resumes from the released workspace', async () => {
  await withWorkbench('manual-macro-save', 2, async (fixture, { page }, trace) => {
    const open = () =>
      page.evaluate(
        (request) =>
          (
            window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
          ).chipViewer.open(request),
        {
          projectPath: fixture.workspaceDir,
          step: fixture.step,
          mode: 'edit' as const,
          editDomain: 'macro' as const,
        },
      )
    const opened = await open()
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
    const revision = async () =>
      JSON.parse(
        await readFile(
          join(fixture.workspaceDir, 'home/engineering-snapshot.json'),
          'utf8',
        ),
      ).workspaceRevision
    const original = await revision()
    const payload = await nativePlacements(opened.geometryManifestPath, commands, 'move')
    expect(payload).toEqual({
      native_dbu_per_micron: 1000,
      native_placements: placements.map(({ instance, x, y, orientation }) => ({
        name: instance,
        x_dbu: x * 1000,
        y_dbu: y * 1000,
        orient: orientation,
        status: 'fixed',
      })),
    })
    await publishViewerCommand(commands, 'control-save-3.json', {
      action: 'save',
      command_id: 3,
      ...payload,
    })
    expect(await result('control-result-save-3.json')).toMatchObject({
      accepted: true,
      command_id: 3,
      action: 'save',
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
    expect(await revision()).toBe(original + 1)
    await closeEditor(page, fixture, fixture.step)
    const reopened = await open()
    expect(reopened.editCommandDirectory).not.toBe(commands)
    expect(
      await nativePlacements(
        reopened.geometryManifestPath,
        reopened.editCommandDirectory!,
        'reload',
      ),
    ).toEqual(payload)
    await closeEditor(page, fixture, fixture.step)
    const offset = (await trace()).length
    await page
      .locator('.workbench-header')
      .getByRole('button', { name: 'Resume', exact: true })
      .click()
    const confirmResume = page
      .locator('.wb-dialog button.wb-primary')
      .filter({ hasText: 'Resume (--resume)' })
    await confirmResume.waitFor({ state: 'visible', timeout: 30000 })
    await expect.poll(() => confirmResume.isEnabled(), { timeout: 30000 }).toBe(true)
    await confirmResume.click()
    await expect
      .poll(
        async () =>
          (await trace())
            .slice(offset)
            .some(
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
    // Verify the new macro_placement EDB itself, without a staging file.
    const ledger = JSON.parse(
      await readFile(join(fixture.workspaceDir, 'home/flow.json'), 'utf8'),
    ) as { steps: { name: string; directory: string }[] }
    const published = ledger.steps.find((row) => row.name === 'macro_placement')!
    expect(
      await nativePlacements(
        join(fixture.workspaceDir, published.directory, 'output/design.edb'),
        null,
        'published',
      ),
    ).toEqual(payload)
    await page
      .locator('.flow-step-card[data-step="macro_placement"][data-status="succeeded"]')
      .waitFor({ timeout: 30000 })
  })
})

it('opens a gated zero-macro workspace without launching an edit window', async () => {
  await withWorkbench('manual-macro-empty', 0, async (fixture, { page }) => {
    await runToGate({ page }, fixture)
    await page
      .locator('.workbench-header')
      .getByTitle(/No hard macros detected/)
      .waitFor({ timeout: 30000 })
    const status = await page.evaluate(
      (request) =>
        (
          window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
        ).chipViewer.isOpen(request),
      {
        projectPath: fixture.workspaceDir,
        step: 'preFloorplan',
      },
    )
    expect(status.open).toBe(false)
    expect(await viewerPids(fixture.workspaceDir)).toEqual([])
  })
})
