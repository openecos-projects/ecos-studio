import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parse } from 'smol-toml'
import { expect, it } from 'vitest'
import type { ElectronApplication, Locator, Page } from 'playwright-core'
import {
  desktopApiIpcChannels,
  type DesktopApi,
  type EccWorkspaceCreateResult,
} from '@ecos-studio/shared'
import { resolveOutDir } from './support/launch'
import {
  importExternalPdk,
  openWorkspaceInUi,
  registerWorkspaceRoot,
  showFlowDag,
  waitToolchainReady,
} from './support/journey'
import { readManifest, seedFlowWorkspace } from './support/flowProjectsFixture'

async function parameters(directory: string) {
  const doc = parse(
    await readFile(join(directory, 'home/params.toml'), 'utf8'),
  ) as unknown as {
    params: {
      core: { utilitization: number }
      macro?: { manual_placement: boolean }
      step_params?: { placement?: { 'place.target_density'?: number } }
    }
  }
  return {
    util: doc.params.core.utilitization,
    manual: doc.params.macro?.manual_placement,
    density: doc.params.step_params?.placement?.['place.target_density'],
  }
}

async function floorplanEditor(page: Page) {
  await page
    .locator('.workspace-tabs')
    .getByRole('button', { name: 'Parameters & Recipes' })
    .click()
  const editor = page.locator('.workspace-step-config-dialog')
  await editor
    .locator('.workspace-step-config-nav')
    .getByRole('button', { name: /^Floorplan\b/ })
    .click()
  await editor.getByRole('button', { name: /^All \(/ }).click()
  return {
    util: editor.locator('[data-parameter-key="floorplan.core_util"] input'),
    manual: editor.locator(
      '[data-parameter-key="macro.manual_placement"] input[type=checkbox]',
    ),
  }
}

async function saveDraft(
  page: Page,
  { expectConfirmation }: { expectConfirmation: boolean },
) {
  const editor = page.locator('.workspace-step-config-dialog')
  const saveAll = page.getByRole('button', { name: /^Save All \(/ })
  const alert = editor.locator('[role="alert"]:visible').first()
  async function waitForSaveState(state: Locator) {
    await state.or(alert).first().waitFor()
    if (await alert.isVisible()) throw new Error(await alert.innerText())
  }

  // Wait for the workspace flow projection to finish loading/refreshing so
  // Save All does not race a transient `Flow execution state is unavailable`.
  await editor
    .locator('.workspace-step-config-nav .workspace-step-config-state')
    .waitFor({ state: 'hidden' })
  await editor.locator('.workspace-step-config-list').waitFor({ state: 'visible' })
  await expect
    .poll(async () =>
      Number(
        (
          await editor
            .locator('.workspace-step-config-nav .workspace-step-config-heading small')
            .textContent()
        )?.trim(),
      ),
    )
    .toBeGreaterThan(1)
  await expect.poll(() => editor.locator(saveAll).isEnabled()).toBe(true)

  await editor.locator(saveAll).click()
  if (expectConfirmation) {
    await waitForSaveState(
      editor.getByRole('heading', { name: 'Review downstream changes' }),
    )
    await editor.getByRole('button', { name: 'Save Only', exact: true }).click()
  }
  await waitForSaveState(editor.filter({ hasNot: saveAll }))
}

// Exercise the renderer and preload, stopping each execution request at Electron main.
async function verifyStepDispatch(app: ElectronApplication, page: Page) {
  const drawer = page.locator('.step-inspector-drawer')
  const selected = await page
    .locator('.flow-step-card.is-selected')
    .getAttribute('data-step')
  expect(selected).toBeTruthy()
  for (const [label, command, payload] of [
    [
      'Run Step (--only)',
      'workspace.runStep',
      { step: selected, rerun: false, resetDependents: false },
    ],
    ['Run From Here (--from)', 'workspace.run', { fromStep: selected, rerun: false }],
    ['Run To Here (--to)', 'workspace.run', { toStep: selected, rerun: false }],
    [
      'Force Rerun (--force)',
      'workspace.runStep',
      { step: selected, rerun: true, resetDependents: false },
    ],
  ] as const) {
    const channel = desktopApiIpcChannels.productCommandExecute
    const received = await app.evaluateHandle(({ BrowserWindow }, channel) => {
      const window = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('#/workspace/'),
      )
      if (!window) throw new Error('Workspace window missing')
      const captured: { args: unknown[] | null } = { args: null }
      window.webContents.ipc.handleOnce(channel, (_event, ...args: unknown[]) => {
        captured.args = args
        throw new Error('Execution request captured by flow control E2E')
      })
      return captured
    }, channel)
    try {
      await drawer.getByRole('button', { name: 'Step actions' }).click()
      await drawer.getByRole('button', { name: label, exact: true }).click()
      if (command === 'workspace.run')
        await page.locator('.wb-dialog button.wb-primary').click()
      await expect
        .poll(() => received.evaluate((value) => value.args !== null), { timeout: 15000 })
        .toBe(true)
      const args = await received.evaluate((value) => value.args!)
      expect(args[0]).toEqual({
        command,
        payload: {
          ...payload,
          workspaceHandle: expect.any(String),
          expectedWorkspaceRevision: expect.any(Number),
          idempotencyKey: expect.any(String),
        },
      })
    } finally {
      await received.dispose()
    }
  }
}

it('persists edits and recipes, inspects the clock, dispatches step controls and forks a parameter snapshot', async () => {
  const fixture = await seedFlowWorkspace(await resolveOutDir('flow-controls-and-params'))
  const launched = await fixture.launch()
  try {
    const { page } = launched
    page.setDefaultTimeout(30000)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    await waitToolchainReady(page)
    const installationId = await importExternalPdk(page, fixture.pdkRoot)
    const binding = await page.evaluate(
      (request) =>
        (window.ecosDesktop as unknown as DesktopApi).pdkInventory.resolveBinding(
          request,
        ),
      {
        projectId: fixture.projectId,
        projectRoot: fixture.root,
        requirement: fixture.requirement,
      },
    )
    expect(binding?.installationId).toBe(installationId)
    const ws = fixture.workspaces.ws_active
    await registerWorkspaceRoot(page, ws.workspaceDir)
    await openWorkspaceInUi(page, ws)
    const drawer = page.locator('.step-inspector-drawer')
    await page
      .locator('.flow-step-card[data-status=succeeded]')
      .filter({ has: page.locator('header[title="Pre-floorplan"]') })
      .click()
    const actions = drawer.getByRole('button', { name: 'Step actions' })
    await page.screenshot({ path: join(launched.outDir, 'step-actions-closed.png') })
    await actions.click()
    await page.screenshot({ path: join(launched.outDir, 'step-actions-open.png') })
    await drawer.getByRole('button', { name: 'Open Chip Viewer', exact: true }).waitFor()
    await actions.click()
    await verifyStepDispatch(launched.app, page)
    await drawer.getByRole('button', { name: 'Close', exact: true }).click()

    await page.getByTitle('Inspect clock & SDC timing constraint').click()
    const clock = page.getByRole('dialog', { name: 'Clock & SDC Quick Inspector' })
    await clock.getByText(/Primary clock in timing file.*10 ns.*100 MHz/).waitFor()
    await clock.getByLabel('Preview period (ns)').fill('8')
    expect(await clock.getByLabel('Preview frequency (MHz)').inputValue()).toBe('125')
    await clock
      .locator('.clock-diff')
      .getByText(/\+ .*create_clock.*clk.*-period 8/)
      .waitFor()
    await clock.getByRole('button', { name: 'Fork Frequency Experiment' }).click()
    const sweep = page.locator('.hub-sweep-form')
    const range = sweep.getByPlaceholder('80, 100, 120')
    await range.fill('100')
    await sweep.getByRole('status').waitFor()
    expect(await sweep.locator('[type=submit]').isDisabled()).toBe(true)
    await range.fill('100, 125')
    await expect.poll(() => sweep.locator('.hub-chip').count()).toBe(2)
    expect(await sweep.locator('[type=submit]').isEnabled()).toBe(true)
    await sweep.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect((await readManifest(fixture.root)).workspaces).toHaveLength(2)

    let fields = await floorplanEditor(page)
    await fields.util.fill('0.53')
    await fields.util.press('Tab')
    await fields.manual.check()
    await saveDraft(page, { expectConfirmation: true })
    await expect
      .poll(() => parameters(ws.workspaceDir), { timeout: 30000 })
      .toMatchObject({ util: 0.53, manual: true })
    await page.reload()
    await showFlowDag(page)
    fields = await floorplanEditor(page)
    expect(Number(await fields.util.inputValue())).toBe(0.53)
    expect(await fields.manual.isChecked()).toBe(true)

    await page.locator('summary').filter({ hasText: 'PPA recipes' }).click()
    const recipe = page.locator('.recipe')
    await recipe.getByRole('button', { name: /^Congestion/ }).click()
    const densityCell = recipe
      .getByRole('row')
      .filter({
        has: page.getByRole('rowheader', { name: 'place.target_density', exact: true }),
      })
      .getByRole('cell')
      .first()
    const [currentDensity, density] = (await densityCell.innerText())
      .split('→')
      .map(Number)
    expect(Number.isFinite(currentDensity)).toBe(true)
    expect(Number.isFinite(density)).toBe(true)
    expect(density).toBeLessThan(currentDensity)
    // Calibrated ICS55 9T congestion recipes only lower floorplan.core_util when
    // congestion is confirmed by both DRC > 1 and positive route LA overflow.
    expect(
      await recipe
        .getByRole('row')
        .filter({
          has: page.getByRole('rowheader', { name: 'floorplan.core_util', exact: true }),
        })
        .count(),
    ).toBe(0)
    await recipe.getByRole('button', { name: 'Fill Draft' }).click()
    await saveDraft(page, { expectConfirmation: false })
    await expect
      .poll(() => parameters(ws.workspaceDir), { timeout: 30000 })
      .toEqual({ util: 0.53, manual: true, density })

    await page.getByRole('button', { name: /^Snapshots/ }).click()
    const snapshot = page
      .getByRole('dialog', { name: 'Parameter Snapshots' })
      .getByRole('listitem')
      .filter({ hasText: 'PPA recipe' })
      .first()
    await snapshot.getByRole('button', { name: 'Fork', exact: true }).click()
    // Snapshot forks use "snapshot" (and a collision suffix) for the child.
    const child = 'snapshot'
    const errorToast = page
      .locator('.p-toast-message-error:visible')
      .filter({ hasText: 'Flow action failed' })
      .first()
    await Promise.race([
      page.waitForURL(
        (url) => {
          const [path, query] = url.hash.slice(1).split('?')
          return (
            path === '/workspace/projects' &&
            new URLSearchParams(query).get('workspaceId') === child
          )
        },
        { timeout: 60000 },
      ),
      errorToast.innerText({ timeout: 60000 }).then((message) => {
        throw new Error(message)
      }),
    ])
    expect(
      (await readManifest(fixture.root)).workspaces.find((w) => w.workspace_id === child)
        ?.source_workspace_id,
    ).toBe('ws_active')
    expect(await parameters(join(fixture.root, child))).toEqual({
      util: 0.53,
      density,
      manual: true,
    })
    // A named fork exercises plain inheritance without replaying the recipe overrides.
    // The snapshot button above uses the UI-generated ID for its separate replay.
    const forkDir = join(fixture.root, 'ws_forked')
    const fork = await page.evaluate(
      async ({ root, directory, projectId }) => {
        const api = window.ecosDesktop as unknown as DesktopApi
        return (await api.productCommands.execute({
          command: 'workspace.create',
          payload: {
            commandId: crypto.randomUUID(),
            projectId,
            projectMode: 'select',
            projectRoot: root,
            targetDirectory: directory,
            deriveFrom: { workspaceId: 'ws_active' },
            workspaceBindings: {},
            workspaceSpec: {
              schemaVersion: 1,
              design: { name: 'gcd', topModule: 'gcd' },
              flow: {
                flowId: 'rtl2gds',
                fromStepId: 'synthesis',
                throughStepId: 'harden',
              },
              parameters: {},
              pdk: { familyId: 'ics55', mode: 'default' },
            },
          },
        })) as EccWorkspaceCreateResult
      },
      {
        root: fixture.root,
        directory: forkDir,
        projectId: fixture.projectId,
      },
    )
    expect(fork.directory).toBe(forkDir)
    expect(
      (await readManifest(fixture.root)).workspaces.find(
        (entry) => entry.workspace_id === 'ws_forked',
      )?.source_workspace_id,
    ).toBe('ws_active')
    const inherited = await parameters(ws.workspaceDir)
    expect(await parameters(forkDir)).toEqual(inherited)
    await openWorkspaceInUi(page, {
      projectRoot: fixture.root,
      workspaceDir: forkDir,
      workspaceHandle: fork.workspaceHandle,
      workspaceRevision: fork.workspaceRevision ?? 1,
      creationId: fork.creationId,
      designName: 'gcd',
    })
    await page.locator('.workbench-more summary').click()
    await page.getByRole('button', { name: 'Reset Flow', exact: true }).click()
    const reset = page.getByRole('dialog', { name: 'Reset Flow' })
    await reset
      .getByText('Clear saved results and reset every step in this workspace?')
      .waitFor()
    expect(
      await reset.getByRole('button', { name: 'Reset Flow', exact: true }).isEnabled(),
    ).toBe(true)
    await reset.getByRole('button', { name: 'Reset Flow', exact: true }).click()
    await reset.waitFor({ state: 'hidden' })
    await expect
      .poll(
        async () =>
          JSON.parse(
            await readFile(join(forkDir, 'home/engineering-snapshot.json'), 'utf8'),
          ).cause,
        { timeout: 30000 },
      )
      .toBe('workspace.flow_reset')
    expect(await parameters(forkDir)).toEqual(inherited)
    expect(errors).toEqual([])
  } finally {
    await launched.close()
  }
})
