import { access, copyFile, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import type { PdkBinding, ProjectManifest } from '@ecos-studio/shared'
import type { ElectronApplication, Locator, Page } from 'playwright-core'
import { describe, expect, it } from 'vitest'
import { readFlowSteps } from './support/flow'
import { importExternalPdk, openProjectHub, waitToolchainReady } from './support/journey'
import { launchE2EApp, repoRoot, resolveOutDir } from './support/launch'
import { createMilestoneShots } from './support/screenshots'

// Only the native picker is outside Playwright. Keep the dialog IPC and import real.
async function pickPath(app: ElectronApplication, trigger: Locator, path: string) {
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [filePath] }
    }
  }, path)
  await trigger.click()
}

async function advance(panel: Locator, step: '2' | '3') {
  await panel.getByTestId('workspace-wizard-continue').click({ timeout: 60_000 })
  await expect.poll(() => panel.getAttribute('data-current-step')).toBe(step)
}

async function checkPlan(panel: Locator) {
  const plan = panel.getByTestId('workspace-create-check-plan')
  const unavailable = panel.getByTestId('workspace-create-check-unavailable')
  const errors = panel.getByTestId('workspace-create-check-error')
  await plan.or(unavailable).or(errors).first().waitFor({ timeout: 120_000 })
  expect(await unavailable.allTextContents()).toEqual([])
  expect(await errors.allTextContents()).toEqual([])
  expect(await plan.isVisible()).toBe(true)
}

async function createWorkspace(page: Page, panel: Locator) {
  await panel.getByTestId('workspace-wizard-create').click()
  const failure = page.getByText('Failed to Create Project', { exact: true })
  const header = page.locator('.workbench-header.flow-header')
  await failure.or(header).first().waitFor({ timeout: 120_000 })
  expect(await failure.count()).toBe(0)
  await page.waitForURL(/#\/workspace\//, { timeout: 60_000 })
  await panel.waitFor({ state: 'detached' })
}

// Read the isolated inventory from Vitest, never via a resolver that can bind on read.
async function readBindings(outDir: string): Promise<PdkBinding[]> {
  const path = join(outDir, 'xdg/state/ecos-studio/resources/pdk-inventory.json')
  return JSON.parse(await readFile(path, 'utf8')).bindings
}

async function readManifest(root: string): Promise<ProjectManifest> {
  return JSON.parse(await readFile(join(root, 'project.json'), 'utf8'))
}

describe('product e2e: backend wizard creates a new project', () => {
  it.each([
    { name: 'gcd', stage: 'synthesis' },
    { name: 'minirv', stage: 'pre_floorplan' },
  ])('binds the ECC project ID for $name starting at $stage', async ({ name, stage }) => {
    const outDir = await resolveOutDir(`wizard-create-project-${name}`)
    const work = join(outDir, 'work')
    const parent = join(work, 'projects')
    const root = join(parent, name)
    await mkdir(work, { recursive: true })
    await mkdir(parent)
    const rtl = stage === 'synthesis'
    const source = join(work, rtl ? 'gcd.v' : 'MiniRV_Synthesis.v.gz')
    if (rtl) {
      await copyFile(join(repoRoot, 'ecc/docs/examples/gcd/gcd.v'), source)
    } else {
      await writeFile(
        source,
        gzipSync(
          'module MiniRV(input clk, input a, output y); assign y = a; endmodule\n',
        ),
      )
    }

    const launched = await launchE2EApp(outDir)
    const { app, page } = launched
    page.setDefaultTimeout(60_000)
    const shot = createMilestoneShots(page, outDir)
    const panel = page.locator('.new-workspace-wizard-panel')
    try {
      await waitToolchainReady(page)
      const pdkRoot =
        process.env.ECOS_E2E_PDK_ROOT ?? join(repoRoot, 'pdk/icsprout55-pdk')
      const pdkInstallationId = await importExternalPdk(page, pdkRoot)
      await page
        .locator('.studio-dashboard .dashboard-actions')
        .getByRole('button', { name: 'New Backend Workspace', exact: true })
        .click()
      await panel.getByRole('button', { name: 'Create Project', exact: true }).click()
      await panel.getByPlaceholder('gcd_backend', { exact: true }).fill(name)
      await pickPath(app, panel.getByPlaceholder('/projects', { exact: true }), parent)
      await panel.getByTitle(root, { exact: true }).waitFor()
      if (rtl) {
        await panel.getByRole('button', { name: 'Browse', expanded: false }).click()
        await pickPath(
          app,
          panel.getByRole('button', { name: 'Select RTL files...' }),
          source,
        )
      } else {
        await panel.locator('#wizard-starting-stage').selectOption('preFloorplan')
      }
      await advance(panel, '2')
      const top = panel.getByLabel('Top Module Name', { exact: true })
      if (rtl) {
        await expect.poll(() => top.innerText(), { timeout: 60_000 }).toBe('gcd')
      } else {
        await pickPath(app, panel.getByRole('button', { name: 'Import Verilog' }), source)
        await expect
          .poll(() => panel.getByPlaceholder('No file imported').inputValue())
          .toBe(source)
        await top.fill('MiniRV')
        expect(await top.inputValue()).toBe('MiniRV')
      }
      const selectedPdk = panel.getByTitle(await realpath(pdkRoot), { exact: true })
      await selectedPdk.getByText('ICS55 (e2e)').waitFor()
      const advanced = panel.getByTestId('advanced-pdk')
      await advanced.locator('summary').click()
      await advanced.getByRole('heading', { name: 'Effective PDK Resources' }).waitFor()
      expect(
        await advanced.getByRole('button', { name: 'Default Config' }).isEnabled(),
      ).toBe(true)

      await advance(panel, '3')
      await checkPlan(panel)
      await shot('ecc-plan')
      expect(await readBindings(outDir)).toEqual([])
      await expect(access(root)).rejects.toMatchObject({ code: 'ENOENT' })
      await createWorkspace(page, panel)
      const manifest = await readManifest(root)
      expect(manifest.project_id).toMatch(new RegExp(`^proj_${name}_[a-f0-9]{12}$`))
      expect(manifest.base_design).toMatchObject(
        rtl ? { top_module: 'gcd' } : { top_module: 'MiniRV', netlist: source },
      )
      expect(manifest.base_design).toHaveProperty('frequency_mhz', 50)
      expect(manifest.workspaces).toHaveLength(1)
      const first = manifest.workspaces[0]!
      const steps = await readFlowSteps(resolve(root, first.workspace_path))
      expect(steps[0]?.name).toBe(stage)
      const binding = {
        projectRoot: await realpath(root),
        projectId: manifest.project_id,
        installationId: pdkInstallationId,
      }
      // This isolated profile must contain no other binding, even with a blank ID.
      expect(await readBindings(outDir)).toMatchObject([binding])
      await shot('workspace-created')

      if (rtl) {
        await openProjectHub(page, root)
        await page
          .getByRole('button', { name: `New workspace in ${name}`, exact: true })
          .click()
        await advance(panel, '2')
        await panel
          .getByRole('button', { name: /ICS55 \(e2e\)/, pressed: true })
          .waitFor()
        // Project Hub locks the next workspace directory, so it skips the create preview.
        await advance(panel, '3')
        await createWorkspace(page, panel)
        const updated = await readManifest(root)
        expect(updated.project_id).toBe(manifest.project_id)
        expect(updated.workspaces).toHaveLength(2)
        const paths = updated.workspaces.map((ws) => resolve(root, ws.workspace_path))
        expect(new Set(paths).size).toBe(2)
        for (const path of paths) await access(join(path, 'home/flow.json'))
        expect(await readBindings(outDir)).toMatchObject([binding])
        await shot('second-workspace-created')
      }
      console.log(
        `${stage}: ${manifest.project_id} bound to ${pdkInstallationId}; evidence: ${outDir}`,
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
  })
})
