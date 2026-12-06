import { expect, it } from 'vitest'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ElectronApplication, Page } from 'playwright-core'
import { selectAppearance } from './support/appearance'
import { launchE2EApp, resolveOutDir } from './support/launch'
import { createMilestoneShots } from './support/screenshots'

const projectName = 'Platform E2E Counter'
const sourceModule = 'platform_counter'
const appearances = [
  ['Dark', 'Graphite Dark', 'silicon-obsidian'],
  ['Light', 'Studio Light', 'silicon-obsidian'],
  ['Light', 'Blueprint Light', 'quantum-indigo'],
  ['Dark', 'ECOS Carbon', 'foundry-emerald'],
  ['Dark', 'Graphite Dark', 'silicon-obsidian'],
] as const

async function verifyAppearance(page: Page) {
  const palettes: string[][] = []
  for (const [mode, name, preset] of appearances) {
    await selectAppearance(page, mode, name)
    const state = await page.evaluate(() => {
      const root = document.documentElement
      const style = getComputedStyle(root)
      const tokens = ['--bg-primary', '--text-primary', '--accent-color'].map((token) =>
        style.getPropertyValue(token).trim(),
      )
      return {
        preset: root.dataset.themePreset,
        dark: root.classList.contains('dark'),
        tokens,
        validColors: tokens.every((color) => CSS.supports('color', color)),
        blurred: Array.from(document.querySelectorAll('body, body *'))
          .filter((element) => element.getClientRects().length > 0)
          .filter((element) => getComputedStyle(element).backdropFilter !== 'none')
          .map((element) => element.className),
      }
    })
    expect(state).toMatchObject({
      preset,
      dark: mode === 'Dark',
      validColors: true,
      blurred: [],
    })
    expect(new Set(state.tokens).size).toBe(state.tokens.length)
    palettes.push(state.tokens)
  }
  expect(new Set(palettes.slice(0, 4).map((tokens) => tokens.join(','))).size).toBe(4)
  expect(palettes[4]).toEqual(palettes[0])
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: 'Appearance' }).waitFor({ state: 'hidden' })
}

async function selectNativeFolder(app: ElectronApplication, path: string) {
  // The OS picker is outside Playwright's renderer. All IPC and file operations are real.
  await app.evaluate(({ dialog }, filePath) => {
    const original = dialog.showOpenDialog
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = original
      return { canceled: false, filePaths: [filePath] }
    }
  }, path)
}

async function verifyTemplateWizard(page: Page, app: ElectronApplication, work: string) {
  const dashboard = page.locator('.studio-dashboard .dashboard-actions')
  const wizard = page.locator('.new-workspace-wizard-panel')
  for (const [id, name, frequency] of [
    ['gcd', 'GCD', 100],
    ['alu_regfile', 'ALU RegFile', 125],
    ['uart_tx', 'UART TX', 100],
  ] as const) {
    await dashboard
      .getByRole('button', { name: 'New Backend Workspace', exact: true })
      .click()
    await wizard.getByRole('button', { name: 'Create Project', exact: true }).click()
    await wizard.getByText('Local design templates', { exact: true }).click()
    const templates = wizard.getByRole('group', { name: 'Local design templates' })
    await templates
      .getByRole('button', { name: `${name} · ${frequency} MHz`, exact: true })
      .click()
    const target = join(work, id)
    await mkdir(target)
    await selectNativeFolder(app, target)
    await wizard.getByRole('button', { name: 'Use Template', exact: true }).click()
    await wizard
      .getByRole('status')
      .filter({ hasText: `Template ${id} applied.` })
      .waitFor()
    expect(await readFile(join(target, 'rtl', `${id}.v`), 'utf8')).toMatch(
      new RegExp(`^module ${id}\\b`),
    )
    const sdc = await readFile(join(target, 'constraints', 'design.sdc'), 'utf8')
    expect(sdc.match(/create_clock[^\n]*-period\s+(\d+(?:\.\d+)?)/)?.[1]).toBe(
      String(1000 / frequency),
    )

    if (id === 'uart_tx') {
      await wizard.getByTestId('workspace-wizard-continue').click()
      await expect.poll(() => wizard.getAttribute('data-current-step')).toBe('2')
      const top = wizard.getByLabel('Top Module Name', { exact: true })
      await expect
        .poll(() =>
          top.evaluate((element) =>
            element instanceof HTMLInputElement
              ? element.value
              : element.textContent?.trim(),
          ),
        )
        .toBe('uart_tx')
      // The wizard displays clock period in ns. A 10 ns period is 100 MHz.
      const period = wizard
        .locator('label')
        .filter({ hasText: 'Target Clock Period (ns)' })
        .locator('..')
        .getByRole('spinbutton')
      await expect.poll(async () => 1000 / Number(await period.inputValue())).toBe(100)
    }
    await wizard.getByTitle('Close', { exact: true }).click()
    await wizard.waitFor({ state: 'hidden' })
  }
}

async function prepareImportProject(root: string) {
  await mkdir(join(root, 'rtl'), { recursive: true })
  await mkdir(join(root, 'default', 'home'), { recursive: true })
  await writeFile(
    join(root, 'rtl', `${sourceModule}.v`),
    `module ${sourceModule}(input clk, output reg [3:0] count);\n  always @(posedge clk) count <= count + 1'b1;\nendmodule\n`,
  )
  const now = new Date().toISOString()
  await writeFile(
    join(root, 'project.json'),
    JSON.stringify({
      schema_version: 1,
      project_id: 'platform_e2e_counter',
      name: projectName,
      design_name: sourceModule,
      project_type: 'backend',
      root_path: root,
      created_at: now,
      updated_at: now,
      base_design: { top_module: sourceModule, rtl_list: [`rtl/${sourceModule}.v`] },
      objectives: {},
      workspaces: [
        {
          workspace_id: 'default',
          workspace_path: 'default',
          name: 'default',
          lifecycle: 'active',
          created_at: now,
          updated_at: now,
        },
      ],
    }),
  )
}

async function verifyProjectHub(
  page: Page,
  app: ElectronApplication,
  projectRoot: string,
) {
  await prepareImportProject(projectRoot)
  await page
    .locator('.dashboard-actions')
    .getByRole('button', { name: 'Open / Import Project', exact: true })
    .click()
  await selectNativeFolder(app, projectRoot)
  await page
    .locator('.project-list-actions')
    .getByRole('button', { name: 'Import', exact: true })
    .click()
  await page
    .locator('.hub-project-title')
    .getByRole('heading', { name: projectName, exact: true })
    .waitFor()
  const tabs = page.locator('.hub-tabs').getByRole('button')
  expect(await tabs.allTextContents()).toEqual([
    'Overview',
    'Compare',
    'Sources',
    'Config',
  ])
  await expect
    .poll(() => tabs.getByText('Overview', { exact: true }).getAttribute('aria-pressed'))
    .toBe('true')
  const compare = tabs.getByText('Compare', { exact: true })
  await compare.click()
  await expect.poll(() => compare.getAttribute('aria-pressed')).toBe('true')
  await tabs.getByText('Sources', { exact: true }).click()
  const editor = page.locator('.monaco-editor .view-lines')
  await editor.waitFor()
  await expect.poll(() => editor.textContent()).toContain(sourceModule)
  await page.getByRole('button', { name: 'HDL Check', exact: true }).click()
  await page
    .getByRole('button', { name: 'HDL Check: 1 modules · Clean', exact: true })
    .waitFor()
  await page.getByText('No diagnostics in scanned files.', { exact: true }).waitFor()
  await tabs.getByText('Config', { exact: true }).click()
  await page.getByRole('region', { name: 'Physical Constraints', exact: true }).waitFor()
}

it('covers appearance, project templates, project import, and command navigation', async () => {
  const outDir = await resolveOutDir('studio-platform-workflows')
  const work = await mkdtemp(join(outDir, 'work-'))
  const { app, page, close } = await launchE2EApp(work)
  page.setDefaultTimeout(8_000)
  const shot = createMilestoneShots(page, outDir)
  try {
    const dashboard = page.locator('.studio-dashboard')
    await dashboard.getByRole('heading', { name: 'ECOS Studio', exact: true }).waitFor()
    expect(await page.pageErrors()).toEqual([])
    await verifyAppearance(page)
    await verifyTemplateWizard(page, app, work)
    await verifyProjectHub(page, app, join(work, 'import-project'))
    await shot('project-config')

    await page.keyboard.press('Control+k')
    const palette = page.getByRole('dialog', { name: 'Command Palette', exact: true })
    const search = palette.getByRole('combobox')
    await expect
      .poll(() => search.evaluate((element) => element === document.activeElement))
      .toBe(true)
    await search.fill('Design Dashboard')
    await palette.getByRole('option', { name: 'Design Dashboard', exact: true }).waitFor()
    await search.press('Enter')
    await palette.waitFor({ state: 'hidden' })
    await dashboard.waitFor()
    expect(await page.pageErrors()).toEqual([])
  } catch (error) {
    await shot('failure').catch(() => undefined)
    throw error
  } finally {
    await close()
  }
}, 60_000)
