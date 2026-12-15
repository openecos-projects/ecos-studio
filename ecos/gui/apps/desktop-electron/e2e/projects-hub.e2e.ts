import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import { createMilestoneShots } from './support/screenshots'
import { resolveOutDir } from './support/launch'
import {
  importExternalPdk,
  openProjectHub,
  registerWorkspaceInApp,
  registerWorkspaceRoot,
  waitToolchainReady,
} from './support/journey'
import { readManifest, seedProjectsHubFixture } from './support/flowProjectsFixture'

it('displays top QoR overview and unified workspace metrics, compares params, persists spec & baseline, repairs and deletes workspaces', async () => {
  const fixture = await seedProjectsHubFixture(await resolveOutDir('projects-hub'))
  const launched = await fixture.launch()
  try {
    const { page } = launched
    page.setDefaultTimeout(30000)
    await waitToolchainReady(page)
    await importExternalPdk(page, fixture.pdkRoot)
    const ws = fixture.workspaces.ws_baseline
    await registerWorkspaceRoot(page, ws.workspaceDir)
    await page.evaluate(
      (root) =>
        (
          window.ecosDesktop as unknown as import('@ecos-studio/shared').DesktopApi
        ).workspace.registerProjectReadRoot(root),
      fixture.root,
    )
    await registerWorkspaceInApp(page, ws)
    await openProjectHub(page, fixture.root, 'ws_opt1')
    const tab = (name: string) =>
      page.locator('.hub-tabs').getByRole('button', { name, exact: true }).click()
    const row = (id: string) =>
      page.locator('tr.workspace-tree-row-shell').filter({
        has: page.getByRole('button', { name: 'Open workspace ' + id, exact: true }),
      })

    // Top QoR overview (score chart + radar) and no legacy Flow Analysis
    await page.locator('.hub-qor-overview .qor-score-panel').waitFor()
    await page.locator('.hub-qor-overview .qor-radar-panel').waitFor()
    expect(await page.locator('.hub-flow-analysis').count()).toBe(0)

    await row('ws_baseline').locator('.workspace-baseline-icon').waitFor()
    // Metrics are merged directly into the Workspaces table
    for (const [workspaceId, tns] of [
      ['ws_baseline', -18],
      ['ws_opt1', -8],
    ] as const) {
      await row(workspaceId)
        .locator(`.ws-col-metric[title="${workspaceId} · Setup TNS: ${tns}"]`)
        .waitFor()
    }

    // Check 2 workspaces to inspect parameter diff popup
    await row('ws_baseline').locator('input.ws-compare-checkbox').check()
    await row('ws_opt1').locator('input.ws-compare-checkbox').check()
    await page.getByRole('button', { name: 'Compare Params', exact: true }).click()
    const paramDiff = page.getByRole('dialog', { name: 'Parameter Differences' })
    await paramDiff.waitFor()
    await paramDiff.locator('button.param-diff-btn', { hasText: 'Close' }).click()
    await paramDiff.waitFor({ state: 'hidden' })

    // Set ws_opt1 as baseline via the workspace row action menu
    await row('ws_opt1').locator('.row-action-menu-trigger').click()
    await page
      .locator('.project-workspaces-panel .row-action-menu')
      .getByRole('button', { name: 'Set as Baseline', exact: true })
      .click()
    await row('ws_opt1').locator('.workspace-baseline-icon').waitFor()
    await expect
      .poll(async () => (await readManifest(fixture.root)).qor_baseline?.workspace_id)
      .toBe('ws_opt1')

    // Spec & Config tab edits project-level Design Spec
    await tab('Spec & Config')
    const specHeading = page.getByRole('heading', { name: 'Design Spec', exact: true })
    await specHeading.waitFor()
    await page.getByRole('button', { name: 'Edit', exact: true }).click()
    const note = 'Target signoff spec for gcd.'
    await page.getByRole('textbox', { name: 'Notes' }).fill(note)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect
      .poll(
        async () =>
          JSON.parse(await readFile(join(fixture.root, '.ecos/studio_meta.json'), 'utf8'))
            .specTargets?.notes,
      )
      .toBe(note)

    await page.reload()
    await tab('Overview')
    await row('ws_opt1').locator('.workspace-baseline-icon').waitFor()
    await tab('Spec & Config')
    await page.getByText(note, { exact: true }).waitFor()

    await tab('Sources')
    await page.locator('.source-item[title="rtl/gcd.v"]').waitFor()
    expect((await stat(join(fixture.root, 'rtl/gcd.v'))).isFile()).toBe(true)

    await tab('Overview')
    const health = page
      .locator('.health')
      .filter({ hasText: '1 project structure issue detected' })
    await health.getByRole('button', { name: 'Inspect & Repair' }).click()
    const preview = page.getByRole('dialog', { name: 'Project structure' })
    await preview.getByText('unregistered-directory', { exact: true }).waitFor()
    await createMilestoneShots(page, launched.outDir)('project-doctor-preview')
    expect(
      (await readManifest(fixture.root)).workspaces.some(
        (w) => w.workspace_id === 'ws_drift',
      ),
    ).toBe(false)
    await preview.getByRole('button', { name: 'Run ecc project doctor --fix' }).click()
    await preview.getByText(/ws_drift.*registered/).waitFor()
    await preview.getByRole('button', { name: 'Close', exact: true }).click()
    await preview.waitFor({ state: 'hidden' })
    await health.waitFor({ state: 'hidden' })

    // Delete ws_drift via its row action menu
    await row('ws_drift').locator('.row-action-menu-trigger').click()
    await page
      .locator('.project-workspaces-panel .row-action-menu')
      .getByRole('button', { name: 'Delete workspace', exact: true })
      .click()
    const confirm = page.getByRole('dialog')
    await confirm.getByText(/Remove ws_drift/i).waitFor()
    await confirm.getByRole('checkbox').uncheck()
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await confirm.waitFor({ state: 'hidden' })
    await row('ws_drift').waitFor({ state: 'detached' })
    expect(
      (await readManifest(fixture.root)).workspaces.map((w) => w.workspace_id).sort(),
    ).toEqual(['ws_baseline', 'ws_opt1'])
    await expect(stat(join(fixture.root, 'ws_drift'))).rejects.toMatchObject({
      code: 'ENOENT',
    })

    const menuTrigger = row('ws_baseline').locator('.row-action-menu-trigger')
    await menuTrigger.click()
    const menu = page.locator('.project-workspaces-panel .row-action-menu')
    for (const section of ['Execution', 'Branch & Compare', 'Maintenance & Signoff'])
      await menu.getByText(section, { exact: true }).waitFor()
    for (const name of [
      'Set as Baseline',
      'Refresh Config',
      'Reset Flow',
      'Export Signoff',
      'Archive workspace',
    ])
      await menu.getByRole('button', { name, exact: true }).waitFor()
    await menu.getByRole('button', { name: 'Run Range / Step…' }).click()
    const run = page.getByRole('dialog', { name: 'Run Range / Step…' })
    await run.getByLabel('To step').selectOption('drc')
    expect(await run.locator('code').innerText()).toBe(
      'ecc run --workspace ws_baseline --resume --to drc',
    )
    await run.getByRole('button', { name: 'Cancel', exact: true }).click()
    await menuTrigger.click()
    await menu.getByRole('button', { name: 'Fork Workspace…' }).click()
    const fork = page.getByRole('dialog', { name: 'Fork Workspace…' })
    const target = 'ws_bounded'
    await fork.getByLabel('New workspace ID').fill(target)
    await fork.getByLabel('From step').selectOption('synthesis')
    await fork.getByLabel('To step').selectOption('drc')
    expect(await fork.locator('code').innerText()).toBe(
      'ecc workspace fork ws_baseline ws_bounded --from synthesis --to drc',
    )
    await fork.getByRole('button', { name: 'Fork', exact: true }).click()
    await row(target).waitFor()
    const forkFlow = JSON.parse(
      await readFile(join(fixture.root, target, 'home/flow.json'), 'utf8'),
    ) as { steps: Array<{ name: string }> }
    expect(forkFlow.steps[0]?.name.toLowerCase()).toBe('synthesis')
    expect(forkFlow.steps[forkFlow.steps.length - 1]?.name.toLowerCase()).toBe('drc')
  } finally {
    await launched.close()
  }
})
