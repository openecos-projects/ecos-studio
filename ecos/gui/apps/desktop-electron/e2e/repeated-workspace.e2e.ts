import { describe, expect, it } from 'vitest'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { parse } from 'smol-toml'
import type { Page } from 'playwright-core'
import { launchE2EApp, repoRoot, resolveOutDir } from './support/launch'
import { prepareGcdProject } from './support/design'
import {
  createBackendProject,
  createDefaultWorkspace,
  importExternalPdk,
  openProjectHub,
  openWorkspaceInUi,
  registerWorkspaceRoot,
  waitToolchainReady,
} from './support/journey'
import { createMilestoneShots } from './support/screenshots'

async function openNextWorkspaceWizard(
  page: Page,
  projectRoot: string,
  projectName: string,
) {
  await openProjectHub(page, projectRoot)
  const newWorkspace = page.getByRole('button', {
    name: `New workspace in ${projectName}`,
    exact: true,
  })
  await newWorkspace.waitFor({ state: 'visible', timeout: 60_000 })
  await newWorkspace.click()
  const panel = page.locator('.new-workspace-wizard-panel')
  await panel.waitFor({ state: 'visible' })
  const continueButton = panel.getByTestId('workspace-wizard-continue')
  await expect.poll(() => panel.getAttribute('data-current-step')).toBe('1')
  await expect.poll(() => continueButton.isEnabled(), { timeout: 60_000 }).toBe(true)
  await continueButton.click()
  await expect.poll(() => panel.getAttribute('data-current-step')).toBe('2')
  await expect
    .poll(() => panel.locator('.top-module-select .p-select-label').innerText(), {
      timeout: 60_000,
    })
    .toBe('gcd')
  expect(
    await panel.getByText('No module declarations were found.', { exact: false }).count(),
  ).toBe(0)
  await expect.poll(() => continueButton.isEnabled(), { timeout: 60_000 }).toBe(true)
  return panel
}

describe('product e2e: repeated workspace creation', () => {
  it.each(['rtl', 'filelist'] as const)(
    'retains the top module and sources when creating another workspace from %s',
    async (mode) => {
      const outDir = await resolveOutDir(`repeated-workspace-${mode}`)
      const design = await prepareGcdProject(join(outDir, 'work'))
      const sourcePath = design.rtlImport.verilog![0]!
      const originalSource = await readFile(sourcePath, 'utf8')
      if (mode === 'filelist') {
        const filelist = join(dirname(sourcePath), 'sources.f')
        await writeFile(filelist, 'gcd.v\n')
        design.rtlImport = { filelist }
      }
      const launched = await launchE2EApp(outDir)
      const { page } = launched
      const shot = createMilestoneShots(page, outDir)
      const projectName = `${mode}-repeat-e2e`
      try {
        await waitToolchainReady(page)
        const projectId = await createBackendProject(page, {
          projectRoot: design.projectRoot,
          name: projectName,
          designName: design.designName,
          rtlImport: design.rtlImport,
        })
        const pdkInstallationId = await importExternalPdk(
          page,
          process.env.ECOS_E2E_PDK_ROOT ?? join(repoRoot, 'pdk/icsprout55-pdk'),
        )
        const first = await createDefaultWorkspace(page, {
          ...design,
          projectId,
          pdkInstallationId,
        })
        await registerWorkspaceRoot(page, first.workspaceDir)
        await openWorkspaceInUi(page, first)

        const panel = await openNextWorkspaceWizard(page, design.projectRoot, projectName)
        await shot('second-workspace-top-module')
        await panel.getByTestId('workspace-wizard-continue').click()
        await expect.poll(() => panel.getAttribute('data-current-step')).toBe('3')
        const snapshots = panel.getByTestId('geometry-mode')
        expect(await snapshots.inputValue()).toBe('eager')
        const saveSnapshots = mode === 'rtl'
        const geometryMode = saveSnapshots ? 'eager' : 'off'
        await snapshots.selectOption(geometryMode)
        await shot('second-workspace-flow-settings')
        const openConfiguration = panel.getByRole('checkbox', {
          name: 'Open Step Configuration after creating',
        })
        expect(await openConfiguration.isChecked()).toBe(false)
        if (mode === 'filelist') await openConfiguration.check()
        await panel.getByTestId('workspace-wizard-create').click()
        await panel.waitFor({ state: 'detached', timeout: 120_000 })
        const readManifest = () =>
          page.evaluate(
            (root) => window.ecosDesktop.projectManagement.readManifest(root),
            design.projectRoot,
          )
        await expect
          .poll(async () => (await readManifest())?.workspaces.length, {
            timeout: 60_000,
          })
          .toBe(2)
        await page.getByText('Creating your workspace', { exact: true }).waitFor({
          state: 'hidden',
          timeout: 120_000,
        })
        const stepConfig = page.getByRole('dialog', {
          name: 'Step Configuration',
          exact: true,
        })
        await page.waitForFunction(
          () => /^#\/workspace\/(?:home|flow)/.test(window.location.hash),
          undefined,
          { timeout: 60_000 },
        )
        if (mode === 'filelist') {
          await stepConfig.waitFor({ state: 'visible', timeout: 60_000 })
          await stepConfig.getByRole('button', { name: 'Close', exact: true }).click()
          await stepConfig.waitFor({ state: 'hidden' })
        } else {
          await page
            .locator('.workbench-header.flow-header')
            .waitFor({ state: 'visible', timeout: 60_000 })
          expect(await stepConfig.count()).toBe(0)
        }
        await shot('second-workspace-created')

        const manifest = await readManifest()
        expect(await readFile(join(design.projectRoot, 'rtl', 'gcd.v'), 'utf8')).toBe(
          originalSource,
        )
        for (const workspace of manifest!.workspaces) {
          const directory = resolve(design.projectRoot, workspace.workspace_path)
          if (directory !== resolve(first.workspaceDir)) {
            const flow = JSON.parse(
              await readFile(join(directory, 'home/flow.json'), 'utf8'),
            )
            expect(flow.options.geometry.snapshot).toBe(saveSnapshots)
            const supportsMode = 'mode' in flow.options.geometry
            if (supportsMode) expect(flow.options.geometry.mode).toBe(geometryMode)
            const { params } = parse(
              await readFile(join(directory, 'home/params.toml'), 'utf8'),
            )
            expect(params).toMatchObject({
              replay: { enabled: supportsMode || saveSnapshots },
            })
          }
          expect(await readFile(join(directory, 'origin/gcd.v'), 'utf8')).toBe(
            originalSource,
          )
        }

        await openNextWorkspaceWizard(page, design.projectRoot, projectName)
        await shot('third-workspace-top-module')
        console.log(
          `${mode}: second workspace created and third wizard retains gcd; evidence: ${outDir}`,
        )
      } catch (error) {
        await shot('failure').catch(() => undefined)
        await writeFile(
          join(outDir, 'failure-ui.txt'),
          await page.locator('body').innerText(),
        ).catch(() => undefined)
        throw error
      } finally {
        await launched.close()
      }
    },
    240_000,
  )
})
