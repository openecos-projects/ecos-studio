import { execFile } from 'node:child_process'
import { chmod, mkdtemp, readFile, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzipSync } from 'node:zlib'
import type { DesktopApi } from '@ecos-studio/shared'
import { expect, it } from 'vitest'
import { prepareDesign } from './support/design'
import { readFlowSteps } from './support/flow'
import { runFlow, setupBackendWorkspace, waitFlowTerminal } from './support/journey'
import { launchE2EApp, resolveOutDir, type E2EApp } from './support/launch'
import {
  activateNativeResume,
  publishViewerCommand,
  startViewerAccessibility,
} from './support/macroViewerFixture'
import { terminateViewers, viewerPids } from './support/nativeViewerProcesses'
import {
  resolveChipViewerBinary,
  resolveEccBinary,
  resolvePdkRoot,
} from './support/p0Fixtures'

type EditStep = 'post_floorplan' | 'routing'
const flowTimeout = 75 * 60_000

// Reuse a real net, track and via master from this design. Overlaying a short
// segment on the same net avoids introducing a disconnected signal or PG rail.
function patchFor(step: EditStep, def: string) {
  const pdn = step === 'post_floorplan'
  const section = pdn ? 'SPECIALNETS' : 'NETS'
  const body =
    def.match(
      new RegExp('^' + section + ' \\d+\\s*;([\\s\\S]*?)^END ' + section, 'm'),
    )?.[1] ?? ''
  for (const entry of body.split(/^\s*-\s+/m).slice(1)) {
    const net = entry.split(/\s+/)[0]
    if (pdn ? !/\+ USE (?:POWER|GROUND)/i.test(entry) : !/\+ USE SIGNAL/i.test(entry))
      continue
    const line = entry.match(
      /(?:ROUTED|NEW)\s+(\S+)(?:\s+(\d+))?(?:\s+\+ SHAPE \w+)?\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+\(\s*(\*|-?\d+)\s+(\*|-?\d+)\s*\)/,
    )
    const via = entry.match(
      /(?:ROUTED|NEW)\s+\S+\s+\(\s*(-?\d+)\s+(-?\d+)\s*\)\s+([A-Za-z_][\w.-]*)/,
    )
    if (!line || (!pdn && !via)) continue
    const [, layer, width, x, y, x2, y2] = line
    const domain = pdn ? 'pdn' : 'net'
    const wire = {
      op: 'add_wire',
      domain,
      net,
      layer,
      points: [
        [Number(x), Number(y)],
        [Number(x2 === '*' ? x : x2), Number(y2 === '*' ? y : y2)],
      ],
      ...(pdn && width ? { width: Number(width) } : {}),
    }
    const ops =
      !pdn && via
        ? [
            wire,
            {
              op: 'add_via',
              domain,
              net,
              at: [Number(via[1]), Number(via[2])],
              via_master: via[3],
            },
          ]
        : [wire]
    return { schema_version: 1, step, units: 'dbu', ops }
  }
  throw new Error('No editable routed geometry found in ' + section)
}

it(
  'opens PDN and routing snapshots with an unreadable DEF, saves through ECC and resumes downstream',
  async () => {
    const ecc = resolveEccBinary()
    const viewerBin = resolveChipViewerBinary()
    await promisify(execFile)(ecc, ['edit', 'apply', '--help'])
    const out = await mkdtemp(join(await resolveOutDir('wire-pdn-editing'), 'run-'))
    const design = await prepareDesign(out)
    const accessibility = await startViewerAccessibility(out)
    let launched: E2EApp | undefined
    let workspaceDir: string | undefined
    try {
      launched = await launchE2EApp(out, {
        standaloneViewer: true,
        adjustEnv(env) {
          env.DBUS_SESSION_BUS_ADDRESS = accessibility.address
          env.ECOS_ECC_BIN_DIR = dirname(ecc)
          env.ECOS_CHIP_VIEWER_BIN = viewerBin
          env.ECOS_RENDER_MODE = 'software'
        },
      })
      const { page } = launched
      const ws = await setupBackendWorkspace(page, {
        ...design,
        pdkRoot: resolvePdkRoot(),
        fromStepId: 'synthesis',
        throughStepId: 'filler',
      })
      workspaceDir = ws.workspaceDir
      const operation = await runFlow(page, ws, 'placement')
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
        const before = gunzipSync(await readFile(defPath)).toString()
        const patch = patchFor(step, before)
        const request = {
          projectPath: ws.workspaceDir,
          step,
          includeWorkspaceState: true,
        }
        const downstream = step === 'post_floorplan' ? 'placement' : 'filler'
        const downstreamState = () =>
          readFlowSteps(ws.workspaceDir).then(
            (steps) => steps.find((s) => s.name === downstream)?.state,
          )
        expect(await downstreamState()).toBe('Success')
        const mode = (await stat(defPath)).mode & 0o777
        await chmod(defPath, 0)
        const opened = await (async () => {
          try {
            await expect(readFile(defPath)).rejects.toMatchObject({ code: 'EACCES' })
            const result = await page.evaluate(
              (request) =>
                (window.ecosDesktop as unknown as DesktopApi).chipViewer.open(request),
              request,
            )
            let openedState: { snapshotEpoch?: number } | undefined
            await expect
              .poll(
                async () => {
                  const state = await page.evaluate(
                    async (request) =>
                      (
                        await (
                          window.ecosDesktop as unknown as DesktopApi
                        ).chipViewer.isOpen(request)
                      ).state,
                    request,
                  )
                  openedState = state as { snapshotEpoch?: number } | undefined
                  return state
                },
                { timeout: 30000 },
              )
              .toMatchObject({
                mode: 'edit',
                editDomain: step === 'routing' ? 'routing' : 'pdn',
                dirty: false,
                busy: false,
                snapshotUpdating: false,
                snapshotEpoch: expect.toSatisfy(
                  (epoch) => typeof epoch === 'number' && epoch > 0,
                ),
              })
            return { ...result, initialEpoch: openedState!.snapshotEpoch! }
          } finally {
            await chmod(defPath, mode)
          }
        })()
        expect(opened.geometryManifestPath).toBe(
          join(dirname(defPath), 'geometry/geometry.manifest'),
        )
        expect(opened.macroStaging).toBeUndefined()
        const control = async (action: 'verify' | 'save') => {
          const id = action === 'verify' ? '1' : '2'
          await publishViewerCommand(
            opened.editCommandDirectory!,
            `control-${action}-${id}.json`,
            {
              command_id: id,
              action,
              edit_kind: 'wire',
              patch,
            },
          )
          const result = join(
            opened.editResultDirectory!,
            `control-result-${action}-${id}.json`,
          )
          await expect
            .poll(
              () =>
                stat(result).then(
                  () => true,
                  () => false,
                ),
              { timeout: 120000 },
            )
            .toBe(true)
          return JSON.parse(await readFile(result, 'utf8'))
        }
        const summary = { wires_added: 1, vias_added: step === 'routing' ? 1 : 0 }
        expect(await control('verify')).toMatchObject({ accepted: true, summary })
        expect(gunzipSync(await readFile(defPath)).toString()).toBe(before)
        expect(await control('save')).toMatchObject({
          accepted: true,
          dirty: false,
          summary,
          geometry_manifest_path: opened.geometryManifestPath,
          workspace_revision: expect.any(Number),
        })
        expect(gunzipSync(await readFile(defPath)).toString()).not.toBe(before)
        const history = JSON.parse(
          await readFile(join(ws.workspaceDir, `config/edit_${step}.json`), 'utf8'),
        )
        expect(history.ops).toEqual(
          expect.arrayContaining(patch.ops.map((op) => expect.objectContaining(op))),
        )
        expect(await downstreamState()).not.toBe('Success')
        // Wait for the viewer's external snapshot watcher to finish reloading
        // the saved manifest; AccessKit reports disabled egui buttons as
        // sensitive, so clicking Resume while pending_reload is active drops it.
        await expect
          .poll(
            () =>
              page.evaluate(
                async (request) =>
                  (
                    await (window.ecosDesktop as unknown as DesktopApi).chipViewer.isOpen(
                      request,
                    )
                  ).state,
                request,
              ),
            { timeout: 30000 },
          )
          .toMatchObject({
            busy: false,
            dirty: false,
            snapshotUpdating: false,
            snapshotEpoch: expect.toSatisfy(
              (epoch) => typeof epoch === 'number' && epoch > opened.initialEpoch,
            ),
          })
        const pids = await viewerPids(ws.workspaceDir)
        expect(pids).toHaveLength(1)
        await activateNativeResume(pids[0]!, {
          ...process.env,
          DBUS_SESSION_BUS_ADDRESS: accessibility.address,
        })
        await expect
          .poll(() => viewerPids(ws.workspaceDir), { timeout: 30000 })
          .toEqual([])
        let resumed: string | undefined
        await expect
          .poll(
            async () => {
              const projection = await page.evaluate(() =>
                window.ecosDesktop.ecc.runtime.operationProjection(),
              )
              resumed = projection.operations.find(
                (op) => op.workspaceDirectory === ws.workspaceDir,
              )?.operationId
              return resumed
            },
            { timeout: 30000 },
          )
          .toBeTruthy()
        expect((await waitFlowTerminal(page, ws, resumed!, flowTimeout)).state).toBe(
          'succeeded',
        )
        expect(await downstreamState()).toBe('Success')
        await page
          .locator(`.flow-step-card[data-step="${downstream}"][data-status="succeeded"]`)
          .waitFor()
      }
    } finally {
      try {
        if (workspaceDir) await terminateViewers(workspaceDir)
      } finally {
        try {
          await launched?.close()
        } finally {
          await accessibility.close()
        }
      }
    }
  },
  3 * flowTimeout + 10 * 60_000,
)
