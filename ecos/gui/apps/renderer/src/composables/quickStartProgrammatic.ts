import {
  ECC_FLOW_STEPS,
  type DesktopApi,
  type ProjectManifestMpc,
  type QuickStartBuiltinResources,
  type ResourceInfo,
} from '@ecos-studio/shared'
import type { MessageKey } from '@/i18n'
import type { Router } from 'vue-router'
import type { WorkspaceConfig } from '@/types'
import { rememberProjectHistoryEntry } from '@/utils/projectHistory'
import { mutateProjectManifest as createManagedProject } from '@/api/projectManifest'
import { createProjectManifestMpcSnapshot, parseMpcSpecDesigns } from '@/utils/mpcSpec'
import {
  runQuickStartWorkflow,
  type QuickStartResourceSnapshot,
  type QuickStartWorkflowHost,
} from './quickStartController'
import { runQuickStartFlow, type QuickStartFlowResult } from './quickStartFlow'
import type { QuickStartRunner } from './quickStartUi'

interface QuickStartProject {
  id: string
  name: string
  root: string
  mpc: ProjectManifestMpc
}

interface QuickStartWorkspace {
  path: string
  config: WorkspaceConfig
}

interface QuickStartActions {
  api: DesktopApi
  router: Pick<Router, 'push'>
  t: (key: MessageKey) => string
  newProject: (
    config: WorkspaceConfig,
    options: { shouldActivate: () => boolean },
  ) => Promise<boolean>
  isOwnerStillActive: () => boolean
  workspaceCreationError: () => string
  syncProjectManagedWorkspace: (
    config: WorkspaceConfig,
    directory: string,
  ) => Promise<void>
  openWorkspaceAgent: (workspacePath: string) => void
  workspaceHandle: (workspacePath: string) => string
  startFlow: Parameters<typeof runQuickStartFlow>[0]['start']
}

export function createProgrammaticQuickStart({
  api,
  router,
  t,
  newProject,
  workspaceCreationError,
  isOwnerStillActive,
  syncProjectManagedWorkspace,
  openWorkspaceAgent,
  workspaceHandle,
  startFlow,
}: QuickStartActions): QuickStartRunner {
  return async (onEvent, signal, onNarration, registerStop) => {
    const narrate = (message: string) => onNarration?.(message)
    signal?.throwIfAborted()
    const versions = await api.app.getVersions()
    let completedFlow: QuickStartFlowResult | undefined
    const host: QuickStartWorkflowHost = {
      appVersion: versions.gui,
      listResources: async () => {
        narrate(t('quickStartPreflight'))
        return resolveQuickStartResources(api, signal)
      },
      navigate: async (surface) => {
        if (surface !== 'project-management') return
        narrate(t('quickStartProjects'))
        await router.push({ path: '/projects', query: { quickStart: '1' } })
      },
      createProject: async (input) => {
        narrate(t('quickStartProjectCreate'))
        if (!input.design?.path.trim() || !input.mpc) {
          throw new Error('Quick Start design or MPC resource is unavailable.')
        }
        const {
          getQuickStartRoot,
          prepareQuickStartProject,
          finalizeQuickStartProject,
          cleanupQuickStartProject,
        } = api.app
        if (
          !getQuickStartRoot ||
          !prepareQuickStartProject ||
          !finalizeQuickStartProject ||
          !cleanupQuickStartProject
        ) {
          throw new Error('Quick Start storage is unavailable in this desktop runtime.')
        }
        if (!(await api.workspace.pathExists(input.design.path))) {
          throw new Error(t('quickStartDesignFileUnavailable'))
        }
        signal?.throwIfAborted()
        const mpc = await quickStartMpcSnapshot(api, input.mpc)
        signal?.throwIfAborted()
        const root = normalizeLocalPath(await getQuickStartRoot())
        const projectName = await nextQuickStartProjectName(api, root, signal)
        signal?.throwIfAborted()
        const attemptToken = crypto.randomUUID()
        const projectRoot = normalizeLocalPath(
          await prepareQuickStartProject(projectName, attemptToken),
        )
        let manifest: Awaited<ReturnType<typeof createManagedProject>>
        try {
          signal?.throwIfAborted()
          manifest = await createManagedProject(projectRoot, {
            type: 'create',
            name: projectName,
            designName: 'gcd',
            projectType: 'backend',
            mpc,
            rtlImport: { verilog: [input.design.path] },
          })
          signal?.throwIfAborted()
          if (!manifest.project_id || !manifest.mpc) {
            throw new Error(t('quickStartManifestIncomplete'))
          }
          await finalizeQuickStartProject(projectRoot, attemptToken)
        } catch (error) {
          try {
            if (!(await cleanupQuickStartProject(projectRoot, attemptToken))) {
              console.warn(
                'Quick Start project rollback could not remove the pending directory.',
                projectRoot,
              )
            }
          } catch (cleanupError) {
            console.warn('Quick Start project rollback failed.', cleanupError)
          }
          throw error
        }
        await api.workspace.registerProjectRoot(projectRoot)
        await writeQuickStartRunRecord(api, projectRoot, {
          design_resource: input.design,
          mpc_resource: input.mpc,
          pdk_resource: input.pdk,
          project: { name: projectName, root: projectRoot },
          schema_version: 'ecos.quick_start.run.v1',
          snapshot: {
            project: {
              design_name: 'gcd',
              managed_mpc: manifest.mpc,
              storage_root: root,
            },
            resources: {
              design: input.design,
              mpc: input.mpc,
              pdk: input.pdk,
            },
          },
          status: 'project_created',
          workflow_id: 'backend-gcd-quick-start',
          workflow_version: '1.0.0',
        })
        try {
          await rememberProjectHistoryEntry({
            id: projectRoot,
            name: projectName,
            path: projectRoot,
            lastOpened: new Date(),
            projectType: 'backend',
          })
        } catch (error) {
          console.warn(
            'Quick Start project was created but could not be added to project history.',
            error,
          )
        }
        return {
          id: manifest.project_id,
          name: projectName,
          root: projectRoot,
          mpc: manifest.mpc,
        }
      },
      createWorkspace: async (input) => {
        const project = input.project as QuickStartProject
        narrate(t('quickStartWorkspaceCreate'))
        const workspaceId = await nextQuickStartWorkspaceId(api, project.root, signal)
        const workspacePath = joinLocalPath(project.root, workspaceId)
        const config: WorkspaceConfig = {
          directory: workspacePath,
          designTool: 'backend',
          pdk: 'ics55',
          pdk_root: input.resources.pdk?.path ?? '',
          pdk_installation_id: input.resources.pdk?.id,
          pdk_requirement: input.resources.pdk
            ? {
                familyId: 'ics55',
                version: input.resources.pdk.version || null,
                manualConfig: null,
              }
            : undefined,
          parameters: {
            design: 'gcd',
            description: 'Created by Quick Start',
            top_module: 'gcd',
            clock: 'clk',
            frequency_max: 50,
            max_fanout: 32,
            die_area_mode: 'utilization_margin',
            utilization: 0.3,
            margin: 2,
            target_density: 0.2,
            target_overflow: 0.1,
          },
          origin_def: '',
          origin_verilog: '',
          // Reuse the project RTL imported by the manifest creation API.
          rtl_list: [],
          design_input_mode: 'rtl',
          pdk_config_mode: 'default',
          pdk_config: { mode: 'default', tech_lef: [], cell_lef: [], liberty: [] },
          flow_config: {
            start_step: 'Synthesis',
            end_step: 'Harden',
            // Full ECC flow catalog, identical to the agent wizard's default
            // range (product decision 2026-09-13, see ecos/agent/docs/diff.md #7).
            steps: [...ECC_FLOW_STEPS],
          },
          mpc: project.mpc,
          project_context: {
            mode: 'select',
            project_id: project.id,
            project_name: project.name,
            project_root: project.root,
            project_json_path: joinLocalPath(project.root, 'project.json'),
          },
        }
        signal?.throwIfAborted()
        const shouldActivate = () => !signal?.aborted && isOwnerStillActive()
        if (!(await newProject(config, { shouldActivate }))) {
          signal?.throwIfAborted()
          throw new Error(workspaceCreationError() || 'Workspace creation failed.')
        }
        await syncProjectManagedWorkspace(config, config.directory)
        await writeQuickStartRunRecord(api, workspacePath, {
          project: { name: project.name, root: project.root },
          schema_version: 'ecos.quick_start.run.v1',
          snapshot: {
            flow: config.flow_config,
            resources: input.resources,
            workspace: config,
          },
          status: 'workspace_created',
          workspace: { id: workspaceId, path: workspacePath },
        })
        signal?.throwIfAborted()
        if (!isOwnerStillActive())
          throw new DOMException('Quick Start owner changed.', 'AbortError')
        return { id: workspaceId, path: workspacePath, config }
      },
      handoff: async (input) => {
        if (!isOwnerStillActive())
          throw new DOMException('Quick Start owner changed.', 'AbortError')
        const project = input.project as QuickStartProject
        narrate(t('quickStartWorkspaceOpen'))
        openWorkspaceAgent((input.workspace as QuickStartWorkspace).path)
        await router.push({
          path: '/workspace/home',
          query: {
            projectRoot: project.root,
            projectName: project.name,
          },
        })
      },
      startFlow: async (input) => {
        const workspace = input.workspace as QuickStartWorkspace
        narrate(t('quickStartLaunch'))
        const handle = workspaceHandle(workspace.path)
        if (!handle) throw new Error(t('quickStartWorkspaceInactive'))
        completedFlow = await runQuickStartFlow({
          api,
          workspaceHandle: handle,
          workspacePath: workspace.path,
          narrate,
          signal,
          registerStop,
          start: startFlow,
          onStarted: async (flowResult) => {
            await writeQuickStartRunRecord(api, workspace.path, {
              flow: {
                operation_id: flowResult.operationId,
                plan: workspace.config.flow_config,
              },
              started_at: new Date().toISOString(),
              status: 'flow_running',
            })
          },
        })
        return completedFlow
      },
    }
    await runQuickStartWorkflow(host, onEvent, signal)
    if (!completedFlow) throw new Error('Quick Start did not return a flow result.')
    return completedFlow
  }
}

function normalizeLocalPath(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '')
}

function joinLocalPath(root: string, child: string): string {
  return `${normalizeLocalPath(root)}/${child}`
}

async function resolveQuickStartResources(
  api: DesktopApi,
  signal?: AbortSignal,
): Promise<QuickStartResourceSnapshot> {
  let builtin: QuickStartBuiltinResources | undefined
  if (api.app.getQuickStartResources) {
    try {
      builtin = await api.app.getQuickStartResources()
    } catch (error) {
      builtin = {
        design: null,
        diagnostics: [
          `Built-in Quick Start resources are unavailable: ${
            error instanceof Error ? error.message : String(error)
          }`,
        ],
        pdk: null,
      }
    }
  }
  signal?.throwIfAborted()
  const listed = (await api.resources.list()).resources
  let pdkCandidate = await api.resources.get('pdk:ics55').catch(() => undefined)
  const ready = (resource: ResourceInfo | undefined) =>
    Boolean(
      resource &&
      resource.path &&
      (resource.status === 'installed' || resource.status === 'update_available') &&
      resource.health.status === 'ok',
    )
  const legacyDesign = listed.find((resource) => {
    const candidate = resource as ResourceInfo & { type?: string; version?: string }
    return (
      candidate.id === 'example:gcd' &&
      (candidate.type as string) === 'design' &&
      ready(resource)
    )
  })
  const design =
    builtin?.design ??
    (legacyDesign
      ? {
          id: legacyDesign.id,
          path: legacyDesign.path!,
          version:
            (legacyDesign as ResourceInfo & { version?: string }).version ?? '1.0.0',
        }
      : null)
  let pdk = ready(pdkCandidate) ? pdkCandidate : undefined
  if (!pdk) {
    pdkCandidate = listed.find(
      (resource) =>
        resource.type === 'pdk' && resource.id.startsWith('pdk:ics55') && ready(resource),
    )
    pdk = ready(pdkCandidate) ? pdkCandidate : undefined
  }
  let pdkImportError: string | undefined
  signal?.throwIfAborted()
  if (!pdk && builtin?.pdk?.path) {
    try {
      const imported = await api.resources.importPdkPath({ path: builtin.pdk.path })
      pdkCandidate = await api.resources.get('pdk:ics55').catch(() => undefined)
      pdk = ready(pdkCandidate) ? pdkCandidate : ready(imported) ? imported : undefined
    } catch (error) {
      pdkImportError = error instanceof Error ? error.message : String(error)
    }
  }
  const mpcCandidates = listed.filter(
    (resource) =>
      resource.type === 'mpc' &&
      resource.id.startsWith('mpc:mpc-frame') &&
      resource.display_name === 'MPC Frame' &&
      resource.installed_version === '0.1.0' &&
      resource.health.managed === true &&
      ready(resource),
  )
  const mpc = mpcCandidates.find((resource) => resource.active) ?? mpcCandidates[0]
  const diagnostics: string[] = []
  if (!design) {
    const candidate = listed.find((resource) => resource.id === 'example:gcd')
    diagnostics.push(
      candidate
        ? `GCD design example:gcd is not Ready (status=${candidate.status}, path=${candidate.path ?? 'none'}, health=${resourceHealth(candidate)}).`
        : 'GCD built-in example is unavailable.',
    )
  }
  if (!pdk) {
    const candidate =
      pdkCandidate ??
      listed.find(
        (resource) => resource.type === 'pdk' && resource.id.startsWith('pdk:ics55'),
      )
    diagnostics.push(
      candidate
        ? `PDK pdk:ics55 is not Ready (status=${candidate.status}, version=${candidate.installed_version ?? 'none'}, path=${candidate.path ?? 'none'}, health=${resourceHealth(candidate)}).`
        : 'PDK pdk:ics55 is not installed (no matching Resource Management identity).',
    )
    if (pdkImportError) {
      diagnostics.push(`Built-in ICS55 PDK import failed: ${pdkImportError}`)
    }
  }
  if (!mpc) {
    const candidate = listed.find(
      (resource) => resource.type === 'mpc' && resource.id.startsWith('mpc:mpc-frame'),
    )
    diagnostics.push(
      candidate
        ? `MPC mpc:mpc-frame is not Ready at version 0.1.0 (status=${candidate.status}, version=${candidate.installed_version ?? 'none'}, managed=${String(candidate.health.managed ?? false)}, health=${resourceHealth(candidate)}).`
        : 'MPC mpc:mpc-frame is not installed (no matching Resource Management identity).',
    )
  }
  return {
    design,
    diagnostics: [...(builtin?.diagnostics ?? []), ...diagnostics],
    pdk: pdk
      ? { id: pdk.id, path: pdk.path!, version: pdk.installed_version ?? '' }
      : null,
    mpc: mpc
      ? {
          displayName: mpc.display_name,
          id: mpc.id,
          path: mpc.path ?? undefined,
          version: mpc.installed_version!,
        }
      : null,
  }
}

function resourceHealth(resource: ResourceInfo): string {
  return String(resource.health.status ?? 'unknown')
}

async function writeQuickStartRunRecord(
  api: DesktopApi,
  projectRoot: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const path = `${normalizeLocalPath(projectRoot)}/quick_start_run.json`
  let current: Record<string, unknown> = {}
  try {
    const existing = await api.workspace.readOptionalProjectTextFile(path)
    if (existing) current = JSON.parse(existing) as Record<string, unknown>
  } catch {
    // A missing record is expected on the first capability.
  }
  const snapshot =
    patch.snapshot && typeof patch.snapshot === 'object'
      ? {
          ...(typeof current.snapshot === 'object' && current.snapshot
            ? current.snapshot
            : {}),
          ...patch.snapshot,
        }
      : current.snapshot
  await api.workspace.writeProjectTextFile(
    path,
    `${JSON.stringify(
      {
        ...current,
        ...patch,
        ...(snapshot ? { snapshot } : {}),
        updated_at: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
  )
}

async function quickStartMpcSnapshot(
  api: DesktopApi,
  resource: NonNullable<QuickStartResourceSnapshot['mpc']>,
) {
  if (!resource.path) throw new Error('Managed MPC path is unavailable.')
  const candidate = {
    resource_id: resource.id,
    display_name: resource.displayName ?? 'MPC Frame',
    installed_version: resource.version,
    path: resource.path,
    spec_path: joinLocalPath(resource.path, 'spec/spec.json.in'),
  }
  const spec = await api.resources.readMpcSpec(resource.id)
  const design = parseMpcSpecDesigns(spec.spec)[0]
  if (!design) throw new Error('MPC Frame has no usable design specification.')
  return createProjectManifestMpcSnapshot(candidate, design)
}

async function nextQuickStartProjectName(
  api: DesktopApi,
  root: string,
  signal?: AbortSignal,
): Promise<string> {
  for (let index = 0; index < 1000; index += 1) {
    signal?.throwIfAborted()
    const suffix = index === 0 ? '' : `_${index + 1}`
    const name = `gcd${suffix}`
    if (!(await api.workspace.pathExists(joinLocalPath(root, name)))) return name
  }
  throw new Error('Unable to allocate a Quick Start Project name.')
}

async function nextQuickStartWorkspaceId(
  api: DesktopApi,
  projectRoot: string,
  signal?: AbortSignal,
): Promise<string> {
  for (let index = 1; index < 1000; index += 1) {
    signal?.throwIfAborted()
    const id = `ws_${String(index).padStart(4, '0')}`
    if (!(await api.workspace.pathExists(joinLocalPath(projectRoot, id)))) return id
  }
  throw new Error('Unable to allocate a Quick Start Workspace ID.')
}
