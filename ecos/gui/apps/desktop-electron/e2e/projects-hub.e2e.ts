import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { it, expect } from 'vitest'
import type { Page } from 'playwright-core'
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

async function assertComparison(page: Page, reversed: boolean) {
  const a = reversed ? 'ws_opt1' : 'ws_baseline'
  const b = reversed ? 'ws_baseline' : 'ws_opt1'
  for (const [label, expected] of [
    ['Workspace A', a],
    ['Workspace B', b],
  ] as const) {
    const select = page
      .locator('label.hub-field')
      .filter({ has: page.getByText(label, { exact: true }) })
      .locator('select')
    await expect.poll(() => select.inputValue(), { timeout: 30000 }).toBe(expected)
  }
  for (const [label, base, opt, unit] of [
    ['Setup WNS', -2, -1, ' ns'],
    ['Die area', 12000, 11000, ' µm²'],
    ['Total power', 5, 4, ' mW'],
    ['DRC violations', 3, 1, ''],
  ] as const) {
    const left = reversed ? opt : base
    const right = reversed ? base : opt
    const delta = right - left
    const cells = page
      .getByRole('row')
      .filter({ has: page.getByRole('rowheader', { name: label, exact: true }) })
      .getByRole('cell')
    await expect
      .poll(() => cells.nth(0).innerText(), { timeout: 30000 })
      .toBe(left + unit)
    expect(await cells.nth(1).innerText()).toBe(right + unit)
    expect(await cells.nth(2).locator('span').innerText()).toBe(
      (delta > 0 ? '+' : '') + delta + unit,
    )
  }
}

it('compares QoR, persists baseline and annotations, repairs and deletes an unregistered workspace', async () => {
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
      page.locator('.workspace-tree-item').filter({
        has: page.getByRole('button', { name: 'Open workspace ' + id, exact: true }),
      })
    await row('ws_baseline').locator('.workspace-baseline-icon').waitFor()
    await tab('Compare')
    await assertComparison(page, false)
    await tab('Overview')
    await row('ws_opt1').locator('.workspace-tree-row').click()
    const analysis = page.locator('.hub-flow-analysis')
    if ((await analysis.getAttribute('open')) === null)
      await analysis.locator('summary').first().click()
    await page.getByRole('tab', { name: 'Dashboard', exact: true }).click()
    for (const [workspaceId, tns] of [
      ['ws_baseline', -18],
      ['ws_opt1', -8],
    ] as const) {
      await analysis
        .locator(`.is-metric[title^="${workspaceId} Setup TNS: ${tns} ("]`)
        .waitFor()
    }
    await page.getByRole('button', { name: 'Set baseline', exact: true }).click()
    await page
      .locator('.dash-baseline-confirm')
      .getByText('Make ws_opt1 the baseline?')
      .waitFor()
    await page
      .locator('.dash-baseline-confirm')
      .getByRole('button', { name: 'Confirm' })
      .click()
    await row('ws_opt1').locator('.workspace-baseline-icon').waitFor()
    await expect
      .poll(async () => (await readManifest(fixture.root)).qor_baseline?.workspace_id)
      .toBe('ws_opt1')
    await tab('Compare')
    await assertComparison(page, true)

    await tab('Config')
    const annotations = page.getByRole('region', { name: 'Workspace annotations' })
    const note = 'Retain this lower-power candidate.'
    const annotation = async () =>
      JSON.parse(await readFile(join(fixture.root, '.ecos/studio_meta.json'), 'utf8'))
        .workspaceAnnotations.ws_opt1
    await annotations.getByRole('button', { name: 'Pin & lock workspace' }).click()
    await annotations.getByRole('button', { name: 'Pinned / locked' }).waitFor()
    await annotations.locator('textarea').fill(note)
    await annotations.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(annotation).toMatchObject({ pinned: true, note })
    await page.reload()
    await tab('Overview')
    await row('ws_opt1').locator('.workspace-baseline-icon').waitFor()
    await row('ws_opt1').locator('.workspace-tree-row').click()
    await tab('Config')
    await expect.poll(() => annotations.locator('textarea').inputValue()).toBe(note)
    expect(
      await annotations
        .getByRole('button', { name: 'Pinned / locked' })
        .getAttribute('aria-pressed'),
    ).toBe('true')
    await tab('Compare')
    await assertComparison(page, true)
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
    await row('ws_drift').locator('.workspace-tree-row').click()
    await tab('Config')
    await page.getByRole('button', { name: 'Delete workspace', exact: true }).click()
    const confirm = page.getByRole('dialog')
    await confirm.getByText(/Remove ws_drift/i).waitFor()
    await confirm.getByRole('checkbox').uncheck()
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await confirm.waitFor({ state: 'hidden' })
    await tab('Overview')
    await row('ws_drift').waitFor({ state: 'detached' })
    expect(
      (await readManifest(fixture.root)).workspaces.map((w) => w.workspace_id).sort(),
    ).toEqual(['ws_baseline', 'ws_opt1'])
    await expect(stat(join(fixture.root, 'ws_drift'))).rejects.toMatchObject({
      code: 'ENOENT',
    })

    const menuTrigger = row('ws_baseline').locator('.row-action-menu-trigger')
    await menuTrigger.click()
    const menu = row('ws_baseline').locator('.row-action-menu')
    for (const section of ['Execution', 'Branch & Compare', 'Maintenance & Signoff'])
      await menu.getByText(section, { exact: true }).waitFor()
    for (const name of [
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
