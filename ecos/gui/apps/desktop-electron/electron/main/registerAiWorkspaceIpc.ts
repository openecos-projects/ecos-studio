import { dirname } from 'node:path'
import { dialog, type IpcMainInvokeEvent } from 'electron'
import {
  desktopApiIpcChannels as channels,
  type AiWorkspaceApi,
  type LocalRtlPickRequest,
} from '@ecos-studio/shared'
import {
  createProjectFromIntake,
  createWorkspaceFromIntake,
  createDraftProject,
  inspectLocalRtl,
  type EccRunner,
} from '../services/ai/localRtlIntakeService'
import {
  applyDraftTransactionally,
  runIsolatedSimulation,
  type DesktopRtlStudioService,
} from '../services/ai/rtlStudioService'
import { createDemoProject } from '../services/ai/demoTemplateService'
import type { AutoClosureService } from '../services/ai/autoClosureService'
import {
  assertOutsideWorkspaces,
  loadProjectRtlContext,
  previewDraftAgainstProject,
} from '../services/ai/projectRtlContext'
import { syncProjectEccToml } from '../services/ai/projectEccTomlSync'
import {
  captureRoot,
  projectScope,
  workspaceOutputs,
} from '../services/ai/projectSources'
import { isPathWithinRoot } from '../services/pathScope'

export interface AiWorkspaceServices {
  assess?: import('../services/ai/ppaPreflight').PpaPreflight
  cli: EccRunner
  studio: Pick<DesktopRtlStudioService, 'generateDraft'>
  closure: Pick<
    AutoClosureService,
    'launch' | 'status' | 'selectBaseline' | 'openCandidate'
  >
  authorize(root: string): Promise<string>
  managedWorkspaceRoots?: () => readonly string[]
  windowGeneration?: () => number
  recordManagedWorkspaceRoots?: (
    ownerRoot: string,
    workspaceRoots: readonly string[],
  ) => void
  managedWorkspace?: () => { projectRoot: string; workspacePath: string } | null
  register(root: string): Promise<string>
  defaultPdk(): Promise<string | undefined>
  policy(): Promise<'read-only' | 'candidate' | 'workspace-write'>
}

type Handler = (event: IpcMainInvokeEvent, value?: unknown) => unknown
export const aiWorkspaceWrites = new Set<string>([
  channels.aiWorkspaceCreateProjectFromIntake,
  channels.aiWorkspaceCreateDemoProject,
  channels.aiWorkspaceApplyDraft,
  channels.aiWorkspaceLaunchAutoClosure,
  channels.aiWorkspaceSelectBaseline,
])

export function registerAiWorkspaceIpc(
  handle: (channel: string, handler: Handler) => void,
  services?: AiWorkspaceServices,
) {
  // The same directory can be explicitly picked as both a source and a destination.
  type Grants = Map<string, Set<LocalRtlPickRequest['kind']>>
  const grants = new WeakMap<IpcMainInvokeEvent['sender'], Grants>()
  function on<K extends keyof AiWorkspaceApi>(
    channel: string,
    fn: (
      input: Parameters<AiWorkspaceApi[K]>[0],
      s: AiWorkspaceServices,
      allowed: Grants,
    ) => ReturnType<AiWorkspaceApi[K]>,
  ) {
    handle(channel, (event, value) => {
      if (!services || !value || typeof value !== 'object' || Array.isArray(value))
        throw Error('Invalid AI workspace request')
      const allowed = grants.get(event.sender) ?? new Map()
      grants.set(event.sender, allowed)
      return fn(value as Parameters<AiWorkspaceApi[K]>[0], services, allowed)
    })
  }
  function sources(paths: readonly string[], allowed: Grants) {
    if (
      !Array.isArray(paths) ||
      paths.length > 512 ||
      !paths.every(
        (p) => allowed.get(p)?.has('files') || allowed.get(p)?.has('directory'),
      )
    )
      throw Error('Choose local RTL sources first')
  }
  async function blockedRoots(s: AiWorkspaceServices, root: string) {
    const blocked = [...(s.managedWorkspaceRoots?.() ?? [])]
    const active = s.managedWorkspace?.()?.workspacePath
    if (active) blocked.push(active)
    // A destination may have been declared before it existed.
    const outputs = await workspaceOutputs(root, blocked)
    if (outputs.some((output) => isPathWithinRoot(root, output)))
      throw Error('Workspace outputs cannot be project roots')
    return outputs
  }
  async function authorize(s: AiWorkspaceServices, path: string) {
    if (typeof path !== 'string') throw Error('Invalid project root')
    const project = await captureRoot(path)
    const excludedWorkspaces = await blockedRoots(s, project.root)
    if ((await s.authorize(project.root)) !== project.root)
      throw Error('Unauthorized project')
    return { ...project, excludedWorkspaces }
  }
  async function authorizedRoot(s: AiWorkspaceServices, path: string) {
    return (await authorize(s, path)).root
  }
  on<'pickLocalRtl'>(
    channels.aiWorkspacePickLocalRtl,
    async ({ kind, suggestedParent }, _s, allowed) => {
      if (!['files', 'directory', 'target', 'pdk'].includes(kind))
        throw Error('Invalid picker')
      const { canceled, filePaths } = await dialog.showOpenDialog(
        kind === 'files'
          ? {
              properties: ['openFile', 'multiSelections'],
              filters: [
                { name: 'RTL', extensions: ['v', 'sv', 'vh', 'svh', 'sdc', 'f'] },
              ],
            }
          : {
              properties: ['openDirectory'],
              defaultPath:
                kind === 'target' &&
                suggestedParent &&
                [...allowed.keys()].some((path) => dirname(path) === suggestedParent)
                  ? suggestedParent
                  : undefined,
            },
      )
      if (!canceled)
        for (const path of filePaths) {
          const kinds = allowed.get(path) ?? new Set<LocalRtlPickRequest['kind']>()
          allowed.set(path, kinds.add(kind))
        }
      return { canceled, paths: canceled ? [] : filePaths }
    },
  )
  on<'inspectLocalRtl'>(
    channels.aiWorkspaceInspectLocalRtl,
    async (input, s, allowed) => {
      if (
        input.runVerification !== undefined &&
        typeof input.runVerification !== 'boolean'
      )
        throw Error('Invalid verification flag')
      if (input.projectRoot !== undefined) {
        const projectRoot = await authorizedRoot(s, input.projectRoot)
        return inspectLocalRtl(
          { ...input, projectRoot, sourcePaths: [] },
          undefined,
          s.assess,
        )
      }
      sources(input.sourcePaths, allowed)
      return inspectLocalRtl(input, undefined, s.assess)
    },
  )
  function requireDestination(
    input: { targetDirectory: string; pdkRoot?: string },
    allowed: Grants,
  ) {
    if (
      !allowed.get(input.targetDirectory)?.has('target') ||
      (input.pdkRoot !== undefined && !allowed.get(input.pdkRoot)?.has('pdk'))
    )
      throw Error('Select project destination and PDK via the dialog')
  }
  on<'createDemoProject'>(
    channels.aiWorkspaceCreateDemoProject,
    async (input, s, allowed) => {
      requireDestination(input, allowed)
      const result = await createDemoProject(
        { ...input, pdkRoot: input.pdkRoot ?? (await s.defaultPdk()) },
        s.cli,
      )
      await s.register(result.projectPath)
      return result
    },
  )
  on<'createProjectFromIntake'>(
    channels.aiWorkspaceCreateProjectFromIntake,
    async (input, s, allowed) => {
      if (input.existingProjectRoot !== undefined) {
        const existingProjectRoot = await authorizedRoot(s, input.existingProjectRoot)
        if (input.pdkRoot !== undefined && !allowed.get(input.pdkRoot)?.has('pdk')) {
          throw Error('Select project destination and PDK via the dialog')
        }
        return createWorkspaceFromIntake(
          {
            ...input,
            existingProjectRoot,
            sourcePaths: [],
            pdkRoot: input.pdkRoot ?? (await s.defaultPdk()),
          },
          s.cli,
        )
      }
      sources(input.sourcePaths, allowed)
      requireDestination(input, allowed)
      const result = await createProjectFromIntake(
        { ...input, pdkRoot: input.pdkRoot ?? (await s.defaultPdk()) },
        s.cli,
      )
      await s.register(result.projectPath)
      return result
    },
  )
  async function authorizeStudioProject(s: AiWorkspaceServices, path: string) {
    const generation = s.windowGeneration?.()
    const project = await authorize(s, path)
    const scope = await projectScope(project)
    if (s.windowGeneration?.() !== generation) throw Error('Unauthorized project')
    s.recordManagedWorkspaceRoots?.(project.root, scope.declaredWorkspaceRoots)
    const excludedWorkspaces = await blockedRoots(s, project.root)
    if (s.windowGeneration?.() !== generation) throw Error('Unauthorized project')
    return { ...project, excludedWorkspaces }
  }
  on<'loadProjectRtlContext'>(
    channels.aiWorkspaceLoadProjectRtlContext,
    async (input, s) =>
      loadProjectRtlContext(await authorizeStudioProject(s, input.projectRoot)),
  )
  on<'previewDraft'>(channels.aiWorkspacePreviewDraft, async (input, s) =>
    previewDraftAgainstProject(input, await authorizeStudioProject(s, input.projectRoot)),
  )
  on<'generateDraft'>(channels.aiWorkspaceGenerateDraft, async (input, s) => {
    if (input.projectRoot === undefined) return s.studio.generateDraft(input)
    const project = await authorizeStudioProject(s, input.projectRoot)
    return s.studio.generateDraft({ ...input, projectRoot: project.root }, project)
  })
  on<'simulateDraft'>(channels.aiWorkspaceSimulateDraft, (input) =>
    runIsolatedSimulation(input),
  )
  on<'applyDraft'>(channels.aiWorkspaceApplyDraft, async (input, s, allowed) => {
    if (input.newProject !== undefined) {
      if (!allowed.get(input.projectRoot)?.has('target'))
        throw Error('Select project destination via the dialog')
      const result = await createDraftProject(input, s.cli, await s.defaultPdk())
      await s.register(result.project.projectPath)
      return result
    }
    const project = await authorizeStudioProject(s, input.projectRoot)
    if (!Array.isArray(input.files) || input.files.length > 32)
      throw Error('Invalid draft file count')
    await assertOutsideWorkspaces(
      project,
      input.files.map((f) => f.path),
    )
    const config = input.syncProjectConfig
    let sync: Awaited<ReturnType<typeof syncProjectEccToml>> | undefined
    const result = await applyDraftTransactionally(
      { projectRoot: project.root, files: input.files },
      async () => {
        if (config && config.syncEccToml !== false)
          sync = await syncProjectEccToml(project, input.files, config, s.cli)
      },
      undefined,
      project,
    )
    return config
      ? {
          ...result,
          eccTomlSynced: sync?.synced ?? false,
          syncedTopModule: sync?.topModule,
          syncedRtlFiles: sync?.rtlFiles,
        }
      : result
  })
  on<'launchAutoClosure'>(channels.aiWorkspaceLaunchAutoClosure, async (input, s) => {
    const policy = await s.policy()
    if (
      policy === 'read-only' ||
      (policy === 'candidate' && input.policy !== 'candidate')
    )
      throw Error('Closure policy denied')
    return s.closure.launch({
      ...input,
      projectRoot: await authorizedRoot(s, input.projectRoot),
    })
  })
  on<'autoClosureStatus'>(channels.aiWorkspaceAutoClosureStatus, async (input, s) =>
    s.closure.status(await authorizedRoot(s, input.projectRoot)),
  )
  on<'selectBaseline'>(channels.aiWorkspaceSelectBaseline, async (input, s) =>
    s.closure.selectBaseline(
      await authorizedRoot(s, input.projectRoot),
      input.workspaceId,
    ),
  )
  on<'openCandidate'>(channels.aiWorkspaceOpenCandidate, async (input, s) =>
    s.closure.openCandidate(
      await authorizedRoot(s, input.projectRoot),
      input.workspaceId,
    ),
  )
}
