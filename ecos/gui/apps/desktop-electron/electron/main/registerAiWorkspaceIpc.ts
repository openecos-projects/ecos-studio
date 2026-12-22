import { dirname, resolve } from 'node:path'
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
import { readProjectManifest } from '../services/eccCli/persistedState'
import { isPathWithinRoot } from '../services/pathScope'
import { sourceRoot } from '../services/studioSourcesJail'

export interface AiWorkspaceServices {
  assess?: import('../services/ai/ppaPreflight').PpaPreflight
  cli: EccRunner
  studio: Pick<DesktopRtlStudioService, 'generateDraft'>
  closure: Pick<
    AutoClosureService,
    'launch' | 'status' | 'selectBaseline' | 'openCandidate'
  >
  authorize(root: string): Promise<string>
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
  async function authorize(s: AiWorkspaceServices, path: string) {
    const root = await sourceRoot(path)
    if ((await s.authorize(root)) !== root) throw Error('Unauthorized project')
    return root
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
        const projectRoot = await authorize(s, input.projectRoot)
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
        const existingProjectRoot = await authorize(s, input.existingProjectRoot)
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
  on<'generateDraft'>(channels.aiWorkspaceGenerateDraft, (input, s) =>
    s.studio.generateDraft(input),
  )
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
    const projectRoot = await authorize(s, input.projectRoot)
    const { workspaces } = await readProjectManifest(projectRoot)
    if (
      !Array.isArray(input.files) ||
      input.files.length > 32 ||
      input.files.some((f) =>
        workspaces.some((w) =>
          isPathWithinRoot(
            resolve(projectRoot, f.path),
            resolve(projectRoot, w.workspace_path),
          ),
        ),
      )
    )
      throw Error('Expected project sources outside workspace outputs')
    return applyDraftTransactionally({ projectRoot, files: input.files })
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
      projectRoot: await authorize(s, input.projectRoot),
    })
  })
  on<'autoClosureStatus'>(channels.aiWorkspaceAutoClosureStatus, async (input, s) =>
    s.closure.status(await authorize(s, input.projectRoot)),
  )
  on<'selectBaseline'>(channels.aiWorkspaceSelectBaseline, async (input, s) =>
    s.closure.selectBaseline(await authorize(s, input.projectRoot), input.workspaceId),
  )
  on<'openCandidate'>(channels.aiWorkspaceOpenCandidate, async (input, s) =>
    s.closure.openCandidate(await authorize(s, input.projectRoot), input.workspaceId),
  )
}
