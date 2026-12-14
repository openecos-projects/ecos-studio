import { realpath } from 'node:fs/promises'
import { isAbsolute, resolve } from 'node:path'
import { isPathWithinRoot } from '../services/pathScope'
import {
  desktopApiIpcChannels as channels,
  type ChipViewerBoundingBox,
  type ChipViewerFocusTargetKind,
  type ChipViewerOpenRequest,
  type ChipViewerTheme,
  type DesktopApi,
  type ProjectManifest,
} from '@ecos-studio/shared'

export type ChipViewerCommands = Omit<
  DesktopApi['chipViewer'],
  | 'replaySettings'
  | 'onStateChanged'
  | 'onSelectionChanged'
  | 'onResumeFlow'
  | 'setTheme'
  | 'canCompareProjectLayouts'
> & {
  setTheme(theme: ChipViewerTheme): Promise<void>
  projectLayoutManifest?(workspacePath: string, step: string): Promise<string>
  compareProjectLayouts?(
    workspacePath: string,
    step: string,
    baselineManifest: string,
  ): Promise<void>
}

function invalid(): never {
  throw new Error('Invalid Chip Viewer request')
}

function record(value: unknown): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  )
    invalid()
  return value as Record<string, unknown>
}

function stepName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    /[/\\]/.test(value) ||
    [...value].some((character) => character < ' ' || character === '\x7f') ||
    value.trim() === '.' ||
    value.trim() === '..'
  )
    invalid()
  return value.trim()
}

function themeName(value: unknown): ChipViewerTheme {
  if (value !== 'light' && value !== 'dark') invalid()
  return value
}

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null || typeof value === 'string') return value
  return invalid()
}

function optionalBoolean(value: unknown): boolean | undefined {
  if (value === undefined || typeof value === 'boolean') return value
  return invalid()
}

function optionalManifest(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (
    typeof value !== 'string' ||
    !isAbsolute(value) ||
    value.includes('\0') ||
    value.split(/[/\\]/).includes('..')
  )
    invalid()
  return value
}

function focusKind(value: unknown): ChipViewerFocusTargetKind {
  switch (value) {
    case 'bbox':
    case 'timing_path':
    case 'clock_tree':
    case 'drc':
    case 'lvs':
    case 'antenna':
    case 'net':
    case 'instance':
      return value
    default:
      return invalid()
  }
}

function boundingBox(value: unknown): ChipViewerBoundingBox | null | undefined {
  if (value === undefined || value === null) return value
  if (
    !Array.isArray(value) ||
    value.length !== 4 ||
    !Array.from(value).every(
      (part) =>
        typeof part === 'number' &&
        Number.isInteger(part) &&
        part >= -2147483648 &&
        part <= 2147483647,
    )
  )
    invalid()
  return value as ChipViewerBoundingBox
}

export function registerChipViewerCommands(
  handle: (
    channel: string,
    handler: (event: unknown, value: unknown) => Promise<unknown>,
  ) => void,
  service: ChipViewerCommands,
  getProjectRoot: () => Promise<string>,
  readSelectedProject?: (
    root: string,
  ) => Promise<{ root: string; manifest: ProjectManifest } | null>,
  authorizeWorkspacePath?: (path: string) => Promise<string>,
): void {
  async function authorizedRoot(value: unknown): Promise<string> {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) invalid()
    const root = await getProjectRoot()
    const requestedRoot = await realpath(value).catch(() => null)
    if (requestedRoot !== root)
      throw new Error('Chip Viewer requires the active workspace')
    return root
  }

  async function openRequest(value: unknown): Promise<ChipViewerOpenRequest> {
    const input = record(value)
    const { mode } = input
    if (mode !== undefined && mode !== 'view' && mode !== 'edit' && mode !== 'replay')
      invalid()
    if (
      input.editDomain !== undefined &&
      !['none', 'macro', 'pdn', 'routing'].some((domain) => domain === input.editDomain)
    )
      invalid()
    const step = stepName(input.step)
    const theme = input.theme === undefined ? undefined : themeName(input.theme)
    const compareStep =
      input.compareStep === undefined ? undefined : stepName(input.compareStep)
    const compareManifest = optionalManifest(input.compareManifest)
    const includeWorkspaceState = optionalBoolean(input.includeWorkspaceState)
    if (
      (compareStep && compareManifest) ||
      ((compareStep || compareManifest) && mode === 'replay')
    )
      invalid()
    const projectPath = await authorizedRoot(input.projectPath)
    if (compareManifest && !isPathWithinRoot(compareManifest, projectPath)) invalid()
    return {
      projectPath,
      step,
      mode,
      ...(theme === undefined ? {} : { theme }),
      ...(compareStep === undefined ? {} : { compareStep }),
      ...(compareManifest === undefined ? {} : { compareManifest }),
      ...(includeWorkspaceState === undefined ? {} : { includeWorkspaceState }),
    }
  }

  handle(channels.chipViewerOpen, async (_event, value) =>
    service.open(await openRequest(value)),
  )
  handle(channels.chipViewerIsOpen, async (_event, value) =>
    service.isOpen(await openRequest(value)),
  )
  handle(channels.chipViewerSetTheme, async (_event, value) =>
    service.setTheme(themeName(record(value).theme)),
  )

  handle(channels.chipViewerFocusTarget, async (_event, value) => {
    const input = record(value)
    const step = stepName(input.step)
    const kind = focusKind(input.kind)
    const bbox = boundingBox(input.bbox)
    const overlay = optionalText(input.overlay) ?? undefined
    if (
      overlay &&
      !['power', 'ir', 'congestion', 'density', 'rudy', 'egr'].includes(overlay)
    )
      invalid()
    if (kind === 'bbox' && !bbox && !overlay) invalid()
    const id = optionalText(input.id)
    const name = optionalText(input.name)
    const highlightNet = optionalText(input.highlightNet)
    const raiseWindow = optionalBoolean(input.raiseWindow)
    await service.focusTarget({
      workspacePath: await authorizedRoot(input.workspacePath),
      step,
      kind,
      id,
      name,
      bbox,
      ...(overlay
        ? { overlay, overlayName: optionalText(input.overlayName) ?? undefined }
        : {}),
      ...(input.layer !== undefined ? { layer: optionalText(input.layer) } : {}),
      highlightNet,
      raiseWindow,
    })
  })

  handle(channels.chipViewerNotifySnapshotUpdating, async (_event, value) => {
    const input = record(value)
    const step = input.step === undefined ? undefined : stepName(input.step)
    const message = optionalText(input.message) ?? undefined
    await service.notifySnapshotUpdating({
      workspacePath: await authorizedRoot(input.workspacePath),
      step,
      message,
    })
  })

  handle(channels.chipViewerReloadSnapshot, async (_event, value) => {
    const input = record(value)
    const step = input.step === undefined ? undefined : stepName(input.step)
    await service.reloadSnapshot({
      workspacePath: await authorizedRoot(input.workspacePath),
      step,
    })
  })

  async function projectLayouts(input: Record<string, unknown>) {
    if (input.baselineStep !== undefined || input.baselineManifest !== undefined)
      invalid()
    const pair = record(input.projectComparison)
    if (
      typeof pair.projectRoot !== 'string' ||
      !isAbsolute(pair.projectRoot) ||
      typeof pair.workspaceId !== 'string' ||
      typeof pair.baselineWorkspaceId !== 'string' ||
      pair.workspaceId === pair.baselineWorkspaceId ||
      typeof input.workspacePath !== 'string'
    )
      invalid()
    const step = stepName(input.step)
    const project = await readSelectedProject?.(pair.projectRoot)
    if (
      !project ||
      project.manifest.project_type === 'frontend' ||
      !service.projectLayoutManifest
    )
      invalid()
    const findWorkspace = async (id: string) => {
      const workspace = project.manifest.workspaces.find(
        (entry) => entry.workspace_id === id,
      )
      if (!workspace) invalid()
      if (!authorizeWorkspacePath) invalid()
      const path = resolve(project.root, workspace.workspace_path)
      return await realpath(await authorizeWorkspacePath(path))
    }
    const [workspacePath, baselinePath] = await Promise.all([
      findWorkspace(pair.workspaceId),
      findWorkspace(pair.baselineWorkspaceId),
    ])
    if (
      workspacePath === baselinePath ||
      workspacePath !== (await realpath(input.workspacePath))
    )
      invalid()
    const [target, baseline] = await Promise.all([
      service.projectLayoutManifest(workspacePath, step),
      service.projectLayoutManifest(baselinePath, step),
    ])
    if ((await realpath(target)) === (await realpath(baseline))) invalid()
    return { workspacePath, step, baseline }
  }

  handle(channels.chipViewerCanCompareProjectLayouts, async (_event, value) => {
    try {
      await projectLayouts(record(value))
      return true
    } catch {
      return false
    }
  })

  handle(channels.chipViewerCompareLayout, async (_event, value) => {
    const input = record(value)
    const step = stepName(input.step)
    if (input.projectComparison !== undefined) {
      const layouts = await projectLayouts(input)
      if (!service.compareProjectLayouts) invalid()
      await service.compareProjectLayouts(
        layouts.workspacePath,
        layouts.step,
        layouts.baseline,
      )
      return
    }
    const baselineStep =
      input.baselineStep === undefined ? undefined : stepName(input.baselineStep)
    const baselineManifest = optionalManifest(input.baselineManifest)
    if (Boolean(baselineStep) === Boolean(baselineManifest) || baselineStep === step)
      invalid()
    const workspacePath = await authorizedRoot(input.workspacePath)
    if (baselineManifest && !isPathWithinRoot(baselineManifest, workspacePath)) invalid()
    await service.compareLayout({ workspacePath, step, baselineStep, baselineManifest })
  })
}
