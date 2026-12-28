import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ECC_FLOW_STEPS, persistedStepName } from '@ecos-studio/shared'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { launchE2EApp, repoRoot, resolveOutDir, type E2EApp } from './support/launch'
import { prepareDesign, type E2EDesign } from './support/design'
import { readChecklistCardMismatches, readFlowSteps } from './support/flow'
import { createMilestoneShots } from './support/screenshots'
import { reviewAndExportSignoffPackage } from './support/signoff'
import {
  cancelFlow,
  createBackendProject,
  createDefaultWorkspace,
  getVersions,
  importExternalPdk,
  openWorkspaceInUi,
  readOperationLog,
  readOverviewStepStates,
  registerWorkspaceRoot,
  runWorkspaceStep,
  showFlowDag,
  waitFlowTerminal,
  waitToolchainReady,
  type WorkspaceJourney,
} from './support/journey'

const ADVISORY_STEPS = new Set(['antenna_check', 'emir'])
const FLOW_TIMEOUT_MS = 75 * 60_000
const PDK_ROOT = process.env.ECOS_E2E_PDK_ROOT ?? join(repoRoot, 'pdk/icsprout55-pdk')

async function findFirstDef(root: string): Promise<string> {
  const pending = [root]
  while (pending.length > 0) {
    const directory = pending.pop()!
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = join(directory, entry.name)
      if (entry.isDirectory()) {
        pending.push(path)
      } else if (/\.def(?:\.gz)?$/i.test(entry.name)) {
        return path
      }
    }
  }
  throw new Error(`No DEF output found under ${root}`)
}

async function expectedEccVersion(): Promise<string> {
  const pyproject = await readFile(join(repoRoot, 'ecc/pyproject.toml'), 'utf8')
  const version = pyproject.match(/^version\s*=\s*"([^"]+)"/m)?.[1]
  if (!version) throw new Error('could not read ecc version from ecc/pyproject.toml')
  // ecc reports its version PEP 440-normalized (0.1.0-alpha.12 → 0.1.0a12).
  return version.replace(
    /-(alpha|beta|rc)\./,
    (_, label) => `${{ alpha: 'a', beta: 'b', rc: 'rc' }[label as string]}`,
  )
}

async function readQualityGateFailures(workspaceDir: string): Promise<string[]> {
  const checklist = JSON.parse(
    await readFile(join(workspaceDir, 'home/checklist.json'), 'utf8'),
  ) as {
    checklist?: Array<{
      id?: string
      category?: string
      state?: string
      blocked?: boolean
    }>
  }
  return (checklist.checklist ?? [])
    .filter((item) => item.category === 'quality_gate')
    .filter((item) => item.state !== 'pass' || item.blocked === true)
    .map((item) => item.id ?? '?')
}

describe('product e2e: backend rtl2gds journey', () => {
  let launched: E2EApp | undefined
  let shot: ReturnType<typeof createMilestoneShots>
  let outDir: string
  let design: E2EDesign
  let workspace: WorkspaceJourney | undefined
  let operationId: string | undefined
  let operationTerminal = false

  beforeAll(async () => {
    outDir = await resolveOutDir('rtl2gds')
    await mkdir(join(outDir, 'work'), { recursive: true })
    design = await prepareDesign(join(outDir, 'work'))
    launched = await launchE2EApp(outDir)
    shot = createMilestoneShots(launched.page, outDir)
    console.log(`e2e output directory: ${outDir}; design: ${design.name}`)
  }, 180_000)

  afterAll(async () => {
    if (launched && workspace && operationId && !operationTerminal) {
      await cancelFlow(launched.page, workspace, operationId).catch(() => undefined)
    }
    await launched?.close()
  })

  it('resolves the pinned ECC toolchain', async () => {
    const page = launched!.page
    const status = await waitToolchainReady(page)
    const versions = await getVersions(page)
    const expected = await expectedEccVersion()
    console.log(`toolchain status: ${status}; versions: ${JSON.stringify(versions)}`)
    expect(versions.ecc).toBe(expected)
    await shot('toolchain-ready')
  })

  it('creates a backend project and a default workspace', async () => {
    const page = launched!.page
    const projectId = await createBackendProject(page, {
      projectRoot: design.projectRoot,
      name: `${design.name}-e2e`,
      designName: design.designName,
      rtlImport: design.rtlImport,
    })
    // The design RTL was imported into the project rtl/ folder by the CLI.
    const manifest = await page.evaluate(
      (root) => window.ecosDesktop.projectManagement.readManifest(root),
      design.projectRoot,
    )
    const rtlList: string[] =
      ((manifest as { base_design?: { rtl_list?: string[] } } | null)?.base_design
        ?.rtl_list as string[] | undefined) ?? []
    expect(rtlList.length).toBeGreaterThan(0)
    for (const entry of rtlList) {
      expect(entry.startsWith('rtl/')).toBe(true)
    }
    const pdkInstallationId = await importExternalPdk(page, PDK_ROOT)
    workspace = await createDefaultWorkspace(page, {
      projectRoot: design.projectRoot,
      projectId,
      designName: design.designName,
      topModule: design.topModule,
      clockPort: design.clockPort,
      frequencyMhz: design.frequencyMhz,
      inputs: design.inputs,
      parameters: design.parameters,
      pdkInstallationId,
    })
    expect(workspace.workspaceDir).toBe(join(design.projectRoot, 'default'))
    await registerWorkspaceRoot(page, workspace.workspaceDir)
    await openWorkspaceInUi(page, workspace)
    for (const step of ADVISORY_STEPS) {
      const card = page.locator(`.flow-step-card[data-step="${step}"]`)
      await card.waitFor({ state: 'attached' })
      await card.scrollIntoViewIfNeeded()
      await shot(`workspace-dashboard-${step}`)
    }
    await shot('workspace-created', '#/projects')
  }, 180_000)

  it(
    'generates a real DEF View snapshot and rejects concurrent requests in the same Workspace',
    async () => {
      const page = launched!.page
      for (const step of ['synthesis', 'pre_floorplan']) {
        const terminal = await runWorkspaceStep(page, workspace!, step, 20 * 60_000)
        expect(terminal.state, `${step} terminal state`).toBe('succeeded')
      }
      const defPath = await findFirstDef(workspace!.workspaceDir)
      expect(defPath).toMatch(/pre[_-]?floorplan.*\.def(?:\.gz)?$/i)
      const results = await page.evaluate(
        async ({ workspaceHandle, defPath }) => {
          const request = () =>
            window.ecosDesktop.productCommands.execute({
              command: 'workspace.defView',
              payload: { workspaceHandle, defPath },
            })
          const settled = await Promise.allSettled([request(), request()])
          return settled.map((result) => {
            if (result.status === 'fulfilled') {
              return { status: result.status, value: result.value }
            }
            const error = result.reason as Error & { code?: string }
            return {
              status: result.status,
              code: error.code ?? null,
              message: error.message ?? String(result.reason),
            }
          })
        },
        { workspaceHandle: workspace!.workspaceHandle, defPath },
      )
      const fulfilled = results.filter((result) => result.status === 'fulfilled')
      const rejected = results.filter((result) => result.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect((rejected[0] as { message: string }).message).toContain(
        'DEF View is already running for this Workspace.',
      )
      const manifestPath = (fulfilled[0]!.value as { geometryManifestPath: string })
        .geometryManifestPath
      expect(existsSync(manifestPath)).toBe(true)

      const retry = await page.evaluate(
        ({ workspaceHandle, defPath }) =>
          window.ecosDesktop.productCommands.execute({
            command: 'workspace.defView',
            payload: { workspaceHandle, defPath },
          }),
        { workspaceHandle: workspace!.workspaceHandle, defPath },
      )
      expect(retry).toMatchObject({ geometryManifestPath: manifestPath })
      expect(existsSync(manifestPath)).toBe(true)
      await shot('def-view-real-snapshot', '#/workspace/home')
    },
    45 * 60_000,
  )

  it(
    'keeps Workspace Flow cards and the run control synchronized during the rtl2gds flow',
    async () => {
      const page = launched!.page
      await showFlowDag(page)
      const flowDashboard = page.locator('.workspace-flow-dashboard')
      await flowDashboard.waitFor({ state: 'visible' })
      const runControl = flowDashboard.locator('.workbench-header .flow-run-start-button')
      const readFlowCardStatus = async (stepName: string) =>
        flowDashboard.locator('.flow-step-card').evaluateAll((cards, name) => {
          const card = cards.find(
            (item) =>
              item.getAttribute('data-step') === name ||
              item.querySelector('header')?.textContent?.trim() === name,
          )
          return card?.getAttribute('data-status') ?? null
        }, stepName)
      const deadline = Date.now() + FLOW_TIMEOUT_MS
      await runControl.click()
      const preflightDialog = page.locator('.wb-dialog')
      let confirmedPreflight = false
      await expect
        .poll(
          async () => {
            const projection = await page.evaluate(() =>
              window.ecosDesktop.ecc.runtime.operationProjection(),
            )
            operationId = projection.operations.find(
              (operation) => operation.workspaceDirectory === workspace!.workspaceDir,
            )?.operationId
            if (
              !operationId &&
              !confirmedPreflight &&
              (await preflightDialog.isVisible().catch(() => false))
            ) {
              const confirm = preflightDialog.locator('button.wb-primary:not([disabled])')
              if (await confirm.isVisible().catch(() => false)) {
                confirmedPreflight = true
                await confirm.click()
              }
            }
            return operationId
          },
          { timeout: 30_000 },
        )
        .toBeTruthy()
      if (!operationId) throw new Error('GUI run control did not start an ECC operation')
      let terminal
      try {
        await shot('flow-running', '#/workspace/home')
        await expect
          .poll(
            async () => {
              const step = (await readFlowSteps(workspace!.workspaceDir)).find(
                (candidate) => candidate.state === 'Ongoing',
              )
              return {
                step: step?.name ?? null,
                cardStatus: step ? await readFlowCardStatus(step.name) : null,
                runBusy: await runControl.getAttribute('aria-busy'),
              }
            },
            { timeout: Math.max(1, deadline - Date.now()) },
          )
          .toMatchObject({ cardStatus: 'running', runBusy: 'true' })
        await shot('workspace-flow-running')
        terminal = await waitFlowTerminal(
          page,
          workspace!,
          operationId,
          Math.max(1, deadline - Date.now()),
        )
      } catch (error) {
        await cancelFlow(page, workspace!, operationId).catch(() => undefined)
        operationTerminal = true
        await shot('flow-timeout')
        throw error
      }
      operationTerminal = true
      if (terminal.state !== 'succeeded') {
        const log = await readOperationLog(page, workspace!, operationId).catch(() => '')
        if (log) console.error(`operation log tail:\n${log}`)
        await shot('flow-failed')
      }
      expect(terminal.state).toBe('succeeded')
      await expect
        .poll(
          async () => {
            const steps = await readFlowSteps(workspace!.workspaceDir)
            const cards = await flowDashboard
              .locator('.flow-step-card')
              .evaluateAll((items) =>
                items.map((item) => ({
                  step: item.getAttribute('data-step'),
                  status: item.getAttribute('data-status'),
                })),
              )
            return {
              allSuccess:
                steps.length > 0 && steps.every((step) => step.state === 'Success'),
              cardsSucceeded:
                cards.length === steps.length &&
                cards.every((card) => card.status === 'succeeded'),
              runBusy: await runControl.getAttribute('aria-busy'),
            }
          },
          { timeout: 30_000 },
        )
        .toEqual({ allSuccess: true, cardsSucceeded: true, runBusy: 'false' })
      await shot('workspace-flow-completed')
      await expect
        .poll(() => readChecklistCardMismatches(page, workspace!.workspaceDir), {
          timeout: 30_000,
        })
        .toEqual([])
    },
    FLOW_TIMEOUT_MS + 120_000,
  )

  it('reports mandatory steps successful with passing quality gates', async () => {
    const page = launched!.page
    const steps = await readOverviewStepStates(page)
    console.log(`overview steps: ${JSON.stringify(steps)}`)
    expect(steps.length).toBeGreaterThan(0)
    for (const step of steps) {
      expect(
        ADVISORY_STEPS.has(step.id) ? ['succeeded', 'failed'] : ['succeeded'],
        `overview step ${step.id}`,
      ).toContain(step.state.toLowerCase())
    }

    const fileSteps = await readFlowSteps(workspace!.workspaceDir)
    expect(
      fileSteps
        .map((step) => step.name)
        .filter((name) => name !== 'lec' && !name.startsWith('lec@')),
    ).toEqual(ECC_FLOW_STEPS.filter((step) => step !== 'lec').map(persistedStepName))
    for (const step of fileSteps) {
      expect(
        ADVISORY_STEPS.has(step.name) ? ['Success', 'Incomplete'] : ['Success'],
        `flow.json step ${step.name}`,
      ).toContain(step.state)
    }

    const gateFailures = await readQualityGateFailures(workspace!.workspaceDir)
    expect(gateFailures, `quality_gate failures: ${gateFailures.join(', ')}`).toEqual([])
    await shot('flow-success', '#/workspace/home')
  }, 120_000)

  it('opens full stage metrics and corner tables from the flow drawer', async () => {
    const { page, app } = launched!
    await showFlowDag(page)
    const drawer = page.locator('.step-inspector-drawer')
    for (const { step, width, height } of [
      { step: 'cts', width: 1280, height: 800 },
      { step: 'sta', width: 1024, height: 768 },
    ]) {
      await app.evaluate(
        ({ BrowserWindow }, size) => {
          BrowserWindow.getAllWindows()[0]!.setSize(size.width, size.height)
        },
        { width, height },
      )
      await page.locator(`.flow-step-card[data-step="${step}"]`).press('Enter')
      await drawer.getByRole('tab', { name: /^Metrics/ }).click()
      const metrics = drawer.locator('.step-metrics')
      await metrics.waitFor()
      if (step === 'cts') {
        await expect
          .poll(() => metrics.locator('.metric-row').count())
          .toBeGreaterThan(10)
        await metrics.getByRole('searchbox').fill('cts_buffer_count')
        expect(await metrics.locator('.metric-row').count()).toBe(1)
        expect(await metrics.innerText()).toContain('CTS Buffer Count')
        expect(await metrics.innerText()).not.toContain('feature/')
      } else {
        await metrics.locator('.phase-table tbody tr').first().waitFor()
        expect(
          await metrics
            .getByRole('button', { name: /^Timing/ })
            .getAttribute('aria-expanded'),
        ).toBe('true')
      }
      expect(await drawer.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(
        true,
      )
      await shot(`step-metrics-${step}`)
      await drawer.press('Escape')
      await drawer.waitFor({ state: 'hidden' })
    }
  }, 120_000)

  it.skipIf(Boolean(process.env.ECOS_E2E_DESIGN_DIR))(
    'reviews and exports the completed GCD signoff package',
    async () => {
      expect.hasAssertions()
      await reviewAndExportSignoffPackage(
        launched!,
        join(outDir, 'gcd_signoff_package.tar.gz'),
        () => shot('rtl2gds-signoff-review'),
      )
    },
    180_000,
  )

  it.skipIf(!process.env.ECOS_E2E_LIT_SUITE)(
    'passes the signoff-lit artifact gate',
    async () => {
      const suite = process.env.ECOS_E2E_LIT_SUITE
      if (!suite) {
        console.log('ECOS_E2E_LIT_SUITE unset; skipping the signoff-lit gate')
        return
      }
      const litCase = join(suite, design.name, `${design.name}.lit`)
      if (!existsSync(litCase)) {
        throw new Error(`Missing signoff-lit case for design ${design.name}: ${litCase}`)
      }
      const outputPath = join(design.projectRoot, 'signoff.tar.gz')
      await launched!.page.evaluate(
        (payload) =>
          window.ecosDesktop.productCommands.execute({
            command: 'workspace.exportSignoff',
            payload,
          }),
        { workspaceHandle: workspace!.workspaceHandle, outputPath },
      )
      expect((await stat(outputPath)).size).toBeGreaterThan(0)
      const escapedName = design.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      const result = spawnSync(
        'bash',
        [
          join(repoRoot, 'ecc/nix/scripts/signoff-lit.sh'),
          suite,
          '--filter',
          `${escapedName}/${escapedName}\\.lit$`,
        ],
        {
          env: {
            ...process.env,
            ECC_REPO_ROOT: join(repoRoot, 'ecc'),
            ECC_FLOW_WORKSPACES: join(outDir, 'work'),
          },
          encoding: 'utf8',
        },
      )
      if (result.status !== 0) {
        console.error(`signoff-lit stdout:\n${result.stdout}`)
        console.error(`signoff-lit stderr:\n${result.stderr}`)
        if (result.error)
          console.error(`signoff-lit spawn error: ${result.error.message}`)
      }
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/Passed\s*:\s*1\b/)
    },
    300_000,
  )
})
