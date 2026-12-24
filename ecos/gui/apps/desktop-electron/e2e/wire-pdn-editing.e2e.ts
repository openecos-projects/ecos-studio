import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import {
  chmod,
  copyFile,
  mkdtemp,
  readFile,
  rename,
  stat,
  writeFile,
} from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync, gzipSync } from 'node:zlib'
import type { DesktopApi } from '@ecos-studio/shared'
import { expect, it } from 'vitest'
import { prepareDesign } from './support/design'
import { readFlowSteps } from './support/flow'
import {
  registerWorkspaceRoot,
  waitToolchainReady,
  runFlow,
  setupBackendWorkspace,
  waitFlowTerminal,
} from './support/journey'
import { launchE2EApp, resolveOutDir, repoRoot, type E2EApp } from './support/launch'
import { publishViewerCommand } from './support/macroViewerFixture'
import { terminateViewers, viewerPids } from './support/nativeViewerProcesses'
import {
  createSeededBackendWorkspace,
  writeJson,
  resolveChipViewerBinary,
  resolveEccBinary,
  resolvePdkRoot,
} from './support/p0Fixtures'

const flowTimeout = 75 * 60_000

async function digest(path: string) {
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex')
}

async function stageRoute(source: string, target: string, step: string) {
  const viewer = join(repoRoot, 'ecos/chip-viewer')
  const binary =
    process.env.ECOS_E2E_STAGE_ROUTE_BIN ||
    join(
      process.env.CARGO_TARGET_DIR || join(viewer, 'target'),
      'release/examples/stage_route',
    )
  const env = { ...process.env }
  if (env.ECCDB_BUILD_DIR) {
    env.LD_LIBRARY_PATH = [env.ECCDB_BUILD_DIR, env.LD_LIBRARY_PATH]
      .filter(Boolean)
      .join(':')
  }
  await promisify(execFile)(binary, [source, target, step], { env })
}

function launchEditor(out: string) {
  return launchE2EApp(out, {
    standaloneViewer: true,
    adjustEnv(env) {
      env.ECOS_CHIP_VIEWER_BIN = resolveChipViewerBinary()
      env.ECOS_ECC_BIN_DIR = dirname(resolveEccBinary())
      env.ECOS_RENDER_MODE = 'software'
    },
  })
}

async function undoPdn(page: E2EApp['page'], directory: string, revision: number) {
  const restored = await page.evaluate(
    async ({ directory, revision }) => {
      const api = window.ecosDesktop as unknown as DesktopApi
      const session = await api.runtime.workspace.open({
        designTool: 'backend',
        directory,
      })
      const scope = { workspaceHandle: session.workspaceHandle, step: 'post_floorplan' }
      const summary = await api.workspace.readLayoutEditSummary(scope)
      const undo = await api.workspace.resetLayoutEdits({
        ...scope,
        expectedWorkspaceRevision: revision,
        commandId: 'undo-pdn-' + revision,
        previous: true,
      })
      return { count: summary?.count, revision: undo.workspace_revision }
    },
    { directory, revision },
  )
  expect(restored).toEqual({ count: 1, revision: revision + 1 })
  return restored.revision
}

async function exerciseSnapshot(
  page: E2EApp['page'],
  workspaceDir: string,
  step: 'routing' | 'post_floorplan',
  defPath: string,
  fixed: boolean,
) {
  const before = gunzipSync(await readFile(defPath)).toString()
  const source = join(dirname(defPath), 'design.edb')
  const historyPath = join(dirname(defPath), 'route-history.json')
  const snapshot = async () =>
    JSON.parse(
      await readFile(join(workspaceDir, 'home/engineering-snapshot.json'), 'utf8'),
    )
  const revision = (await snapshot()).workspaceRevision
  const original = await digest(source)
  const request = {
    projectPath: workspaceDir,
    step,
    mode: 'edit' as const,
  }
  const downstream = step === 'post_floorplan' ? 'preplace' : 'filler'
  const downstreamState = () =>
    readFlowSteps(workspaceDir).then(
      (steps) => steps.find((s) => s.name === downstream)?.state,
    )
  expect(await downstreamState()).toBe('Success')
  const status = () =>
    page.evaluate(
      (r) => (window.ecosDesktop as unknown as DesktopApi).chipViewer.isOpen(r),
      request,
    )
  const liveState = () =>
    page.evaluate(
      async (r) =>
        (
          await (window.ecosDesktop as unknown as DesktopApi).chipViewer.isOpen({
            ...r,
            includeWorkspaceState: true,
          })
        ).state,
      request,
    )
  const ready = async (afterEpoch = 0) => {
    const loaded = async () => {
      const state = await liveState()
      return state?.open &&
        state.mode === 'edit' &&
        !state.busy &&
        !state.dirty &&
        state.editDomain === (step === 'routing' ? 'routing' : 'pdn') &&
        !state.snapshotUpdating
        ? state.snapshotEpoch
        : 0
    }
    await expect.poll(loaded, { timeout: 30000 }).toBeGreaterThan(afterEpoch)
  }
  const close = async () => {
    await terminateViewers(workspaceDir)
    await expect.poll(status, { timeout: 30000 }).toMatchObject({ open: false })
  }
  const open = async () => {
    const result = await page.evaluate(
      (r) => (window.ecosDesktop as unknown as DesktopApi).chipViewer.open(r),
      request,
    )
    expect(result).toMatchObject({ spawned: true, geometryManifestPath: source })
    await expect.poll(status, { timeout: 30000 }).toMatchObject({ open: true })
    await expect.poll(() => viewerPids(workspaceDir), { timeout: 30000 }).toHaveLength(1)
    await ready()
    return result
  }
  // Root can read chmod(0) files. Make the DEF unavailable there too.
  const hidden = process.getuid?.() === 0 ? defPath + '.hidden' : undefined
  const mode = (await stat(defPath)).mode & 0o777
  if (hidden) await rename(defPath, hidden)
  else await chmod(defPath, 0)
  const opened = await (async () => {
    try {
      await expect(readFile(defPath)).rejects.toMatchObject({
        code: hidden ? 'ENOENT' : 'EACCES',
      })
      const result = await open()
      // The live channel must refresh the native database without losing the
      // original ECC publication bridge or writing a physical edit.
      const epoch = (await liveState())?.snapshotEpoch
      if (!epoch) throw new Error('Viewer disconnected before snapshot refresh')
      const target = { workspacePath: workspaceDir, step }
      await page.evaluate(
        (r) =>
          (window.ecosDesktop as unknown as DesktopApi).chipViewer.notifySnapshotUpdating(
            r,
          ),
        target,
      )
      await expect
        .poll(liveState)
        .toMatchObject({ snapshotUpdating: true, dirty: false, busy: false })
      await page.evaluate(
        (r) => (window.ecosDesktop as unknown as DesktopApi).chipViewer.reloadSnapshot(r),
        target,
      )
      await ready(epoch)
      expect(await digest(source)).toBe(original)
      return result
    } finally {
      if (hidden) await rename(hidden, defPath)
      else await chmod(defPath, mode)
    }
  })()
  expect(opened.macroStaging).toBeUndefined()
  const commands = opened.editCommandDirectory
  const results = opened.editResultDirectory
  if (!commands || !results) throw new Error('Missing native routing bridge')
  const save = async (id: number) => {
    const staged = join(commands, `routes-${id}.edb`)
    await stageRoute(source, staged, id === 1 ? 'unchanged' : step)
    await publishViewerCommand(commands, `control-save-${id}.json`, {
      command_id: id,
      action: 'save',
      native_routes: true,
    })
    const result = join(results, `control-result-save-${id}.json`)
    await expect
      .poll(
        () =>
          readFile(result, 'utf8')
            .then(JSON.parse)
            .catch(() => undefined),
        { timeout: 120000 },
      )
      .toMatchObject({ command_id: id, action: 'save' })
    await expect
      .poll(async () => (await status()).saving ?? false, { timeout: 30000 })
      .toBe(false)
    await expect(stat(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    return JSON.parse(await readFile(result, 'utf8'))
  }

  // An unmodified snapshot must not create an edit or invalidate the flow.
  expect(await save(1)).toMatchObject({
    accepted: false,
    message: expect.stringContaining('No route translations to publish'),
  })
  expect(await digest(source)).toBe(original)
  expect(gunzipSync(await readFile(defPath)).toString()).toBe(before)
  expect((await snapshot()).workspaceRevision).toBe(revision)
  await expect(stat(historyPath)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await downstreamState()).toBe('Success')

  if (fixed) {
    // GCD emits only FIXED power rails. Native edits must preserve them.
    const target = join(commands, 'protected.edb')
    await stageRoute(source, target, 'fixed')
    await expect(stat(target)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await digest(source)).toBe(original)
    await close()
    return
  }
  const beforeSaveEpoch = (await liveState())!.snapshotEpoch
  expect(await save(2)).toMatchObject({
    accepted: true,
    geometry_manifest_path: source,
  })
  let edited = await digest(source)
  expect(edited).not.toBe(original)
  expect(gunzipSync(await readFile(defPath)).toString()).not.toBe(before)
  expect(JSON.parse(await readFile(historyPath, 'utf8'))).toEqual({
    schema_version: 2,
    backend: 'eccdb',
    step,
    sha256: edited,
    ops: [
      {
        revision,
        before: original,
        after: edited,
        applied_count: step === 'routing' ? 2 : 1,
      },
    ],
  })
  const updated = await snapshot()
  expect(updated.cause).toBe('workspace.edit.publish_routes')
  expect(updated.workspaceRevision).toBe(revision + 1)
  expect(updated.stalePredecessor.invalidatedStepIds).toContain(downstream)
  expect(await downstreamState()).toBe('Unstart')

  let publishedRevision = updated.workspaceRevision
  if (step === 'post_floorplan') {
    // The file bridge can acknowledge publication before the native watcher
    // starts reloading. Wait until the viewer has consumed the saved EDB.
    await ready(beforeSaveEpoch)
    // Studio undo must refresh the existing bridge as well as the native canvas.
    const epoch = (await liveState())!.snapshotEpoch
    const restored = await undoPdn(page, workspaceDir, publishedRevision)
    await ready(epoch)
    expect(await digest(source)).toBe(original)
    expect(await save(3)).toMatchObject({
      accepted: true,
      geometry_manifest_path: source,
    })
    publishedRevision = (await snapshot()).workspaceRevision
    expect(publishedRevision).toBe(restored + 1)
    edited = await digest(source)
    expect(edited).not.toBe(original)
  }

  // Reopening must work even with stale downstream artifacts.
  await close()
  await open()
  await close()
  return { revision: publishedRevision, source, edited, original }
}

// A separate, never-run workspace supplies an editable PDN. GCD's generated
// FIXED power network is kept intact and tested independently below.
it('publishes a movable PDN through the native bridge and invalidates preplace', async () => {
  const out = await mkdtemp(join(await resolveOutDir('wire-pdn-editing'), 'pdn-'))
  const seed = await createSeededBackendWorkspace({ outDir: out })
  const { workspaceDir, workspace, service } = seed
  let launched: E2EApp | undefined
  try {
    const ledgerPath = join(workspaceDir, 'home/flow.json')
    const snapshotPath = join(workspaceDir, 'home/engineering-snapshot.json')
    const ledger = JSON.parse(await readFile(ledgerPath, 'utf8'))
    const snapshot = JSON.parse(await readFile(snapshotPath, 'utf8'))
    const pdn = snapshot.stepOutputs.steps.find(
      (row: { step: string }) => row.step === 'post_floorplan',
    )
    const defPath = join(workspaceDir, pdn.def.path)
    const def = [
      'VERSION 5.8 ;',
      'DESIGN gcd ;',
      'UNITS DISTANCE MICRONS 1000 ;',
      'DIEAREA ( 0 0 ) ( 20000 20000 ) ;',
      'SPECIALNETS 1 ;',
      '- VDD + USE POWER + ROUTED MET1 300 + SHAPE STRIPE ( 2000 2000 ) ( 6000 2000 ) ;',
      'END SPECIALNETS',
      'END DESIGN',
      '',
    ].join('\n')
    await writeFile(defPath, gzipSync(def))
    const view = await service.defView({
      workspaceHandle: workspace.workspaceHandle,
      defPath,
    })
    await copyFile(
      view.geometryManifestPath,
      join(dirname(defPath), 'design.edb'),
      constants.COPYFILE_EXCL,
    )
    for (const row of ledger.steps) {
      row.state = 'Success'
      const path = join(workspaceDir, row.directory, 'state.json')
      await writeJson(path, {
        ...JSON.parse(await readFile(path, 'utf8')),
        state: 'Success',
      })
      const output = snapshot.stepOutputs.steps.find(
        (o: { step: string }) => o.step === row.name,
      )
      output.state = 'Success'
      if (row.name === 'post_floorplan') output.def.exists = true
      if (row.name === 'preplace') break
    }
    snapshot.flow = ledger
    snapshot.analysis.steps = ledger.steps
    await writeJson(ledgerPath, ledger)
    await writeJson(snapshotPath, snapshot)
    launched = await launchEditor(out)
    await waitToolchainReady(launched.page)
    await registerWorkspaceRoot(launched.page, workspaceDir)
    const result = await exerciseSnapshot(
      launched.page,
      workspaceDir,
      'post_floorplan',
      defPath,
      false,
    )
    if (!result) throw new Error('Missing PDN publication')
    expect(gunzipSync(await readFile(defPath)).toString()).toMatch(
      /SPECIALNETS 1[\s\S]*- VDD[\s\S]*ROUTED MET1/,
    )
    await undoPdn(launched.page, workspaceDir, result.revision)
    expect(await digest(result.source)).toBe(result.original)
  } finally {
    try {
      await terminateViewers(workspaceDir)
    } finally {
      try {
        await launched?.close()
      } finally {
        await seed.cleanup()
      }
    }
  }
}, 180000)

it(
  'opens PDN and routing snapshots with an unreadable DEF, saves through ECC and resumes downstream',
  async () => {
    const ecc = resolveEccBinary()
    await promisify(execFile)(ecc, ['edit', 'publish-routes', '--help'])
    const out = await mkdtemp(join(await resolveOutDir('wire-pdn-editing'), 'run-'))
    const design = await prepareDesign(out)
    let launched: E2EApp | undefined
    let workspaceDir: string | undefined
    try {
      launched = await launchEditor(out)
      const { page } = launched
      const ws = await setupBackendWorkspace(page, {
        ...design,
        pdkRoot: resolvePdkRoot(),
        fromStepId: 'synthesis',
        throughStepId: 'filler',
      })
      workspaceDir = ws.workspaceDir
      const operation = await runFlow(page, ws, 'filler')
      expect(
        (await waitFlowTerminal(page, ws, operation.operationId, flowTimeout)).state,
      ).toBe('succeeded')

      for (const step of ['post_floorplan', 'routing'] as const) {
        const info = await page.evaluate(
          (step) =>
            (
              window.ecosDesktop as unknown as DesktopApi
            ).workspaceResources.resolveStepInfo({ id: 'layout', step }),
          step,
        )
        const defPath = info.info.def
        if (typeof defPath !== 'string') throw new Error('Missing output DEF for ' + step)

        const result = await exerciseSnapshot(
          page,
          ws.workspaceDir,
          step,
          defPath,
          step === 'post_floorplan',
        )
        if (step === 'post_floorplan') continue
        if (!result) throw new Error('Missing routing publication')
        ws.workspaceRevision = result.revision
        const resumed = await runFlow(page, ws, 'filler')
        expect(
          (await waitFlowTerminal(page, ws, resumed.operationId, flowTimeout)).state,
        ).toBe('succeeded')
        expect(await digest(result.source)).toBe(result.edited)
        expect(
          (await readFlowSteps(ws.workspaceDir)).find((s) => s.name === 'filler')?.state,
        ).toBe('Success')
        await page
          .locator(`.flow-step-card[data-step="filler"][data-status="succeeded"]`)
          .waitFor()
      }
    } finally {
      try {
        if (workspaceDir) await terminateViewers(workspaceDir)
      } finally {
        await launched?.close()
      }
    }
  },
  2 * flowTimeout + 10 * 60_000,
)
