import { randomUUID } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import type { Page } from 'playwright-core'
import type {
  EccRuntimeOperation,
  EccWorkspaceCreateRequest,
  EccWorkspaceCreateResult,
} from '@ecos-studio/shared'
import './bridge'

export interface WorkspaceJourney {
  projectRoot: string
  workspaceDir: string
  workspaceHandle: string
  workspaceRevision: number
  creationId?: string
  designName: string
}

export async function getVersions(
  page: Page,
): Promise<Record<string, string | undefined>> {
  return page.evaluate(() => window.ecosDesktop.app.getVersions())
}

/** Ready = dev-wrapper (repo source runtime) or ready (installed/external bundle). */
export async function waitToolchainReady(
  page: Page,
  timeoutMs = 60_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const state = await page.evaluate(() => window.ecosDesktop.cliInstaller.getStatus())
    if (state.status === 'ready' || state.status === 'dev-wrapper') return state.status
    if (state.status !== 'installing' && state.status !== 'not-installed') {
      throw new Error(`ECC toolchain not ready: ${state.status} ${state.error ?? ''}`)
    }
    if (Date.now() > deadline) {
      throw new Error(
        `ECC toolchain not ready within ${timeoutMs}ms (status: ${state.status})`,
      )
    }
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
}

export async function importExternalPdk(page: Page, root: string): Promise<string> {
  const snapshot = await page.evaluate(
    (request) => window.ecosDesktop.pdkInventory.import(request),
    { root, familyId: 'ics55', displayName: 'ICS55 (e2e)' },
  )
  if (!snapshot.id) {
    throw new Error(
      `PDK import produced no installation id (readiness: ${snapshot.readiness ?? 'unknown'})`,
    )
  }
  return snapshot.id
}

export async function createBackendProject(
  page: Page,
  input: {
    projectRoot: string
    name: string
    designName: string
    rtlImport?: { filelist?: string; verilog?: string[] }
  },
): Promise<string> {
  await page.evaluate((request) => window.ecosDesktop.projectManifest.mutate(request), {
    projectRoot: input.projectRoot,
    mutation: {
      type: 'create',
      name: input.name,
      designName: input.designName,
      projectType: 'backend',
      mpc: null,
      ...(input.rtlImport ? { rtlImport: input.rtlImport } : {}),
    },
  })
  const manifest = await page.evaluate(
    (root) => window.ecosDesktop.projectManagement.readManifest(root),
    input.projectRoot,
  )
  if (!manifest?.project_id) {
    throw new Error('project manifest missing project_id after create')
  }
  return manifest.project_id
}

export interface CreateWorkspaceInput {
  fromStepId?: string
  throughStepId?: string
  projectRoot: string
  projectId: string
  workspaceName?: string
  designName: string
  topModule: string
  clockPort: string
  frequencyMhz: number
  inputs: Array<{ inputId: string; role: string; path: string }>
  parameters: Record<string, unknown>
  pdkInstallationId: string
}

/**
 * Default to <projectRoot>/default so produced workspaces
 * satisfy the signoff-lit layout (<name>/default/home/flow.json). RTL was
 * imported at project creation; the workspace reuses the project design RTL,
 * so rtl/filelist inputs are dropped here.
 */
export async function createDefaultWorkspace(
  page: Page,
  input: CreateWorkspaceInput,
): Promise<WorkspaceJourney> {
  const targetDirectory = join(input.projectRoot, input.workspaceName ?? 'default')
  const workspaceInputs = input.inputs.filter(
    (item) => item.role !== 'rtl' && item.role !== 'filelist',
  )
  const payload: EccWorkspaceCreateRequest = {
    commandId: randomUUID(),
    targetDirectory,
    projectId: input.projectId,
    projectRoot: input.projectRoot,
    pdkInstallationId: input.pdkInstallationId,
    pdkRequirement: { familyId: 'ics55', version: null, manualConfig: null },
    workspaceBindings: {
      inputs: Object.fromEntries(workspaceInputs.map((i) => [i.inputId, i.path])),
      pdk: { root: '' },
    },
    workspaceSpec: {
      schemaVersion: 1,
      design: {
        name: input.designName,
        topModule: input.topModule,
        clockPort: input.clockPort,
      },
      inputMode: 'rtl',
      inputs: workspaceInputs.map(({ inputId, role }) => ({ inputId, role })),
      pdk: { familyId: 'ics55', mode: 'default' },
      flow: {
        flowId: 'rtl2gds',
        ...(input.fromStepId || input.throughStepId
          ? {
              fromStepId: input.fromStepId ?? 'synthesis',
              ...(input.throughStepId ? { throughStepId: input.throughStepId } : {}),
            }
          : {}),
      },
      parameters: {
        'design.frequency_mhz': input.frequencyMhz,
        ...input.parameters,
      },
    },
  }
  const result = (await page.evaluate(
    (request) => window.ecosDesktop.productCommands.execute(request),
    { command: 'workspace.create', payload },
  )) as EccWorkspaceCreateResult
  if (!result.directory || !result.workspaceHandle) {
    throw new Error(
      `workspace.create returned an incomplete result: ${JSON.stringify(result)}`,
    )
  }
  return {
    projectRoot: input.projectRoot,
    workspaceDir: result.directory,
    workspaceHandle: result.workspaceHandle,
    workspaceRevision: result.workspaceRevision ?? 1,
    creationId: result.creationId,
    designName: input.designName,
  }
}

export async function registerWorkspaceRoot(
  page: Page,
  workspaceDir: string,
): Promise<void> {
  await page.evaluate(
    (path) => window.ecosDesktop.workspace.registerProjectRoot(path),
    workspaceDir,
  )
}

/**
 * Perform the renderer-side bookkeeping the creation wizard would have done
 * (recent-Workspaces entry + creation journal completion).
 */
export async function registerWorkspaceInApp(
  page: Page,
  ws: WorkspaceJourney,
): Promise<void> {
  await page.evaluate(
    async ({ workspaceDir, creationId }) => {
      const entry = {
        designTool: 'backend',
        id: workspaceDir,
        lastOpened: new Date().toISOString(),
        name: workspaceDir.split('/').filter(Boolean).pop() ?? workspaceDir,
        path: workspaceDir,
      }
      const existing: unknown = await window.ecosDesktop.settings.get('recent_projects')
      const kept = Array.isArray(existing)
        ? existing.filter(
            (item) =>
              !item ||
              typeof item !== 'object' ||
              (item as { path?: unknown }).path !== workspaceDir,
          )
        : []
      await window.ecosDesktop.settings.set('recent_projects', [entry, ...kept])
      if (creationId) {
        await window.ecosDesktop.productCommands.execute({
          command: 'workspace.completeCreation',
          payload: { creationId },
        })
      }
    },
    { workspaceDir: ws.workspaceDir, creationId: ws.creationId },
  )
}

export async function openProjectHub(
  page: Page,
  projectRoot: string,
  workspaceId?: string,
) {
  await page.evaluate(
    ({ projectRoot, workspaceId }) => {
      const query = new URLSearchParams({ projectRoot })
      if (workspaceId) query.set('workspaceId', workspaceId)
      window.location.hash = `#/projects?${query}`
    },
    { projectRoot, workspaceId },
  )
  await page
    .locator('.hub-project-title')
    .getByText(projectRoot, { exact: true })
    .waitFor({
      state: 'visible',
      timeout: 60_000,
    })
}

export async function showFlowDag(page: Page): Promise<void> {
  const tab = page
    .locator('.workspace-tabs')
    .getByRole('button', { name: 'Flow DAG', exact: true })
  await tab.waitFor({ state: 'visible', timeout: 60_000 })
  if ((await tab.getAttribute('aria-current')) !== 'page') await tab.click()
  await page.locator('.flow-body').waitFor({ state: 'visible' })
}

/** Open the requested workspace through Project Hub and verify its live Flow DAG. */
export async function openWorkspaceInUi(page: Page, ws: WorkspaceJourney): Promise<void> {
  await registerWorkspaceInApp(page, ws)
  const manifest = await page.evaluate(
    (root) => window.ecosDesktop.projectManagement.readManifest(root),
    ws.projectRoot,
  )
  const workspace = manifest?.workspaces.find(
    (entry) => resolve(ws.projectRoot, entry.workspace_path) === resolve(ws.workspaceDir),
  )
  if (!manifest || !workspace)
    throw new Error(`Workspace missing from project manifest: ${ws.workspaceDir}`)

  await openProjectHub(page, ws.projectRoot, workspace.workspace_id)
  const openButton = page.locator('.project-workspaces-panel').getByRole('button', {
    name: `Open workspace ${workspace.workspace_id}`,
    exact: true,
  })
  await openButton.click({ timeout: 60_000 })
  await page.waitForFunction(
    ({ projectRoot, workspaceId }) => {
      const [path, query] = window.location.hash.split('?')
      const params = new URLSearchParams(query)
      return (
        path === '#/workspace/home' &&
        params.get('projectRoot') === projectRoot &&
        params.get('workspaceId') === workspaceId
      )
    },
    { projectRoot: ws.projectRoot, workspaceId: workspace.workspace_id },
    { timeout: 60_000 },
  )
  await showFlowDag(page)
  const deadline = Date.now() + 120_000
  for (;;) {
    const steps = await readOverviewStepStates(page).catch(() => [])
    if (steps.length > 0) break
    if (Date.now() > deadline) {
      throw new Error('workspace dashboard did not report flow steps within 120s')
    }
    await new Promise((resolve) => setTimeout(resolve, 1_000))
  }
  await page.waitForFunction(
    (workspaceName) => {
      const title = document.querySelector('.project-name')?.textContent?.trim() ?? ''
      return title.endsWith(` / ${workspaceName}`)
    },
    basename(ws.workspaceDir),
    { timeout: 60_000 },
  )
}

/** Toolchain → PDK import → project → default workspace → open it in the UI. */
export async function setupBackendWorkspace(
  page: Page,
  input: Omit<CreateWorkspaceInput, 'projectId' | 'pdkInstallationId'> & {
    pdkRoot: string
    rtlImport?: { filelist?: string; verilog?: string[] }
  },
): Promise<WorkspaceJourney> {
  await waitToolchainReady(page)
  const projectId = await createBackendProject(page, {
    projectRoot: input.projectRoot,
    name: `${input.designName}-e2e`,
    designName: input.designName,
    ...(input.rtlImport ? { rtlImport: input.rtlImport } : {}),
  })
  const pdkInstallationId = await importExternalPdk(page, input.pdkRoot)
  const workspace = await createDefaultWorkspace(page, {
    ...input,
    projectId,
    pdkInstallationId,
  })
  await registerWorkspaceRoot(page, workspace.workspaceDir)
  await openWorkspaceInUi(page, workspace)
  return workspace
}

export async function runFlow(
  page: Page,
  ws: WorkspaceJourney,
  toStep?: string,
): Promise<EccRuntimeOperation> {
  const operation = (await page.evaluate(
    (request) => window.ecosDesktop.productCommands.execute(request),
    {
      command: 'workspace.run',
      payload: {
        workspaceHandle: ws.workspaceHandle,
        expectedWorkspaceRevision: ws.workspaceRevision,
        idempotencyKey: randomUUID(),
        rerun: false,
        ...(toStep ? { toStep } : {}),
      },
    },
  )) as EccRuntimeOperation
  if (!operation.operationId) {
    throw new Error(`workspace.run returned no operationId: ${JSON.stringify(operation)}`)
  }
  return operation
}

export async function waitFlowTerminal(
  page: Page,
  ws: WorkspaceJourney,
  operationId: string,
  timeoutMs: number,
): Promise<EccRuntimeOperation> {
  const wait = page.evaluate(
    (request) => window.ecosDesktop.ecc.runtime.waitForOperation(request),
    { workspaceHandle: ws.workspaceHandle, operationId },
  ) as Promise<EccRuntimeOperation>
  let timer: ReturnType<typeof setTimeout>
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () =>
        reject(new Error(`flow did not reach a terminal state within ${timeoutMs}ms`)),
      timeoutMs,
    )
  })
  try {
    return await Promise.race([wait, timeout])
  } finally {
    clearTimeout(timer!)
  }
}

export async function runWorkspaceStep(
  page: Page,
  ws: WorkspaceJourney,
  step: string,
  timeoutMs: number,
): Promise<EccRuntimeOperation> {
  const snapshot = (await page.evaluate(
    (workspaceHandle) => window.ecosDesktop.ecc.runtime.snapshot({ workspaceHandle }),
    ws.workspaceHandle,
  )) as { engineeringSnapshot?: { workspaceRevision?: number } }
  const workspaceRevision = snapshot.engineeringSnapshot?.workspaceRevision
  if (typeof workspaceRevision !== 'number') {
    throw new Error(`Workspace revision is unavailable before running ${step}`)
  }
  const operation = (await page.evaluate(
    (request) => window.ecosDesktop.productCommands.execute(request),
    {
      command: 'workspace.runStep',
      payload: {
        workspaceHandle: ws.workspaceHandle,
        expectedWorkspaceRevision: workspaceRevision,
        idempotencyKey: randomUUID(),
        step,
      },
    },
  )) as EccRuntimeOperation
  if (!operation.operationId) {
    throw new Error(`workspace.runStep returned no operationId for ${step}`)
  }
  const terminal = await waitFlowTerminal(page, ws, operation.operationId, timeoutMs)
  const updated = (await page.evaluate(
    (workspaceHandle) => window.ecosDesktop.ecc.runtime.snapshot({ workspaceHandle }),
    ws.workspaceHandle,
  )) as { engineeringSnapshot?: { workspaceRevision?: number } }
  if (typeof updated.engineeringSnapshot?.workspaceRevision === 'number') {
    ws.workspaceRevision = updated.engineeringSnapshot.workspaceRevision
  }
  return terminal
}

export async function cancelFlow(
  page: Page,
  ws: WorkspaceJourney,
  operationId: string,
): Promise<void> {
  await page.evaluate((request) => window.ecosDesktop.productCommands.execute(request), {
    command: 'workspace.cancel',
    payload: { workspaceHandle: ws.workspaceHandle, operationId },
  })
}

export async function readOperationLog(
  page: Page,
  ws: WorkspaceJourney,
  operationId: string,
): Promise<string> {
  const result = await page.evaluate(
    (request) => window.ecosDesktop.ecc.runtime.operationLog(request),
    { workspaceHandle: ws.workspaceHandle, operationId },
  )
  return result.content
}

interface OverviewStep {
  stepId?: string
  state?: string
}

/** Steps as reported by the app-level overview contract (driver seam). */
export async function readOverviewStepStates(
  page: Page,
): Promise<Array<{ id: string; state: string }>> {
  const result = (await page.evaluate(() =>
    window.ecosDesktop.backendWorkspace.refreshOverview(),
  )) as { overview?: { flow?: { data?: { steps?: OverviewStep[] } } } }
  const steps = result.overview?.flow?.data?.steps ?? []
  return steps.map((step) => ({ id: step.stepId ?? '?', state: step.state ?? '?' }))
}
