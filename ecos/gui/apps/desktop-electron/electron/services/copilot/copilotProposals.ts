import { LOCAL_SERVER_AUTOPILOT_BUDGET } from '@ecos/ai-core/autopilot'
import { replacementDiff } from './rtlDiff'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import {
  validateMacroPlacementsProposal,
  type MacroPlacement,
  type MacroRect,
  type CopilotMacroPlacementProposal,
  type CopilotRtlDiffProposal,
} from '@ecos-studio/shared'
import {
  parseMacroLocationTcl,
  type MacroPlacementEntry,
} from '../chipViewerMacroLocationTcl'
import { checkRtlPath, containedFile, readOptional, sha256 } from '../rtlPatch'
import { runFastcheck } from '../fastcheckService'
import { object, type CopilotTurn } from './copilotRuntime'

export interface MacroGeometry {
  dbuPerMicron: number
  inventory: (MacroPlacement & { placed: boolean })[]
  dieArea: MacroRect
  coreArea: MacroRect | null
}
export async function rtlProposal(
  turn: CopilotTurn,
  args: Record<string, unknown>,
  dryRun: () => Promise<Record<string, unknown>>,
): Promise<CopilotRtlDiffProposal> {
  const { path } = args
  if (typeof path !== 'string') throw Error('Expected RTL path')
  checkRtlPath(path)
  const projectRoot = turn.context.projectRoot
  const current = await readOptional(await containedFile(projectRoot, path))
  const baseSha256 = sha256(current)
  const preview = await dryRun()
  if (typeof preview.error === 'string') throw Error(preview.error)
  if (
    (args.baseSha256 !== undefined &&
      String(args.baseSha256).toLowerCase() !== baseSha256) ||
    (preview.truncated !== true && preview.baseSha256 !== baseSha256)
  )
    throw Error('RTL preview unavailable or source changed')
  let proposedContent = args.content
  if (
    proposedContent === undefined &&
    typeof args.oldText === 'string' &&
    args.oldText &&
    typeof args.newText === 'string'
  ) {
    const parts = current.toString('utf8').split(args.oldText)
    if (parts.length < 2 || (parts.length > 2 && args.replaceAll !== true))
      throw Error('RTL excerpt is missing or ambiguous')
    proposedContent = parts.join(args.newText)
  }
  if (typeof proposedContent !== 'string') throw Error('Missing proposed content')
  const nextSha256 = sha256(proposedContent)
  const diff =
    preview.truncated === true
      ? replacementDiff(path, current.toString('utf8'), proposedContent)
      : preview
  const { addedLines, removedLines, unifiedDiff } = diff
  if (
    (preview.truncated !== true && preview.nextSha256 !== nextSha256) ||
    typeof unifiedDiff !== 'string' ||
    typeof addedLines !== 'number' ||
    typeof removedLines !== 'number'
  )
    throw Error('Invalid RTL dry-run result')
  const fastcheck = await runFastcheck(
    { projectRoot, overrides: [{ path, content: proposedContent }] },
    turn.env,
  )
  return {
    id: randomUUID(),
    projectRoot,
    path,
    baseSha256,
    nextSha256,
    proposedContent,
    unifiedDiff,
    addedLines,
    removedLines,
    fastcheck,
    status: 'pending',
    summary: '修改 ' + path,
  }
}
export async function macroProposal(
  turn: CopilotTurn,
  args: Record<string, unknown>,
  readGeometry: () => Promise<MacroGeometry>,
  show: () => Promise<unknown>,
): Promise<CopilotMacroPlacementProposal> {
  const { workspaceId, projectRoot } = turn.context
  if (!workspaceId || args.workspaceId !== workspaceId)
    throw Error('Macro proposal requires the active workspace')
  const expectedRevision = await turn.readWorkspaceRevision?.()
  if (
    expectedRevision === undefined ||
    (args.expectedRevision !== undefined && args.expectedRevision !== expectedRevision)
  )
    throw Error('Workspace revision unavailable or changed')
  const { inventory, coreArea, dieArea, dbuPerMicron } = await readGeometry()
  const sizes = new Map(inventory.map((m) => [m.instance, m]))
  const data = await show()
  const record = object(Array.isArray(data) ? data[0] : data)
  const current = record.placements
  if (!Array.isArray(current)) throw Error('Current macro placements unavailable')
  const sized = (p: MacroPlacementEntry): MacroPlacement => ({
    ...p,
    width: sizes.get(p.instance)?.width ?? 0,
    height: sizes.get(p.instance)?.height ?? 0,
  })
  const previous = new Map(
    inventory.filter((m) => m.placed).map((m) => [m.instance, sized(m)]),
  )
  if (Array.isArray(record.file_placements)) {
    for (const entry of record.file_placements) previous.set(entry.instance, sized(entry))
  }
  for (const entry of current) previous.set(entry.instance, sized(entry))
  const beforePlacements = [...previous.values()]
  let placements: MacroPlacement[]
  if (args.action === 'import') {
    if ((typeof args.content === 'string') === (typeof args.path === 'string'))
      throw Error('Provide macro content or path')
    const content =
      typeof args.content === 'string'
        ? args.content
        : await readFile(await containedFile(projectRoot, String(args.path)), 'utf8')
    placements = parseMacroLocationTcl(content).map(sized)
  } else {
    if (typeof args.instance !== 'string') throw Error('Invalid instance name')
    if (args.action === 'remove') {
      if (!previous.delete(args.instance)) throw Error('Unknown placed instance')
    } else {
      if (
        typeof args.orientation !== 'string' ||
        typeof args.x !== 'number' ||
        typeof args.y !== 'number'
      )
        throw Error('Invalid macro placement')
      previous.set(
        args.instance,
        sized({
          instance: args.instance,
          orientation: args.orientation,
          x: args.x,
          y: args.y,
        }),
      )
    }
    placements = [...previous.values()]
  }
  const manifestFile = await containedFile(projectRoot, 'macro.json')
  const manifest = await readFile(manifestFile, 'utf8').catch((e) => {
    if (e.code === 'ENOENT') return undefined
    throw e
  })
  let mpcManifest: unknown
  if (manifest !== undefined) {
    try {
      mpcManifest = JSON.parse(manifest)
    } catch {
      mpcManifest = null
    }
  }
  const haloUm = typeof args.haloUm === 'number' ? args.haloUm : undefined
  const geometry = {
    dbuPerMicron,
    placements,
    beforePlacements,
    dieArea,
    coreArea,
    haloUm,
  }
  const validation = validateMacroPlacementsProposal({ ...geometry, mpcManifest })
  const tclContent = placements
    .map(
      (p) =>
        'placeInstance ' +
        [p.instance, p.x, p.y, p.orientation].join(' ') +
        '\nsetInstancePlacementStatus -status fixed -name ' +
        p.instance +
        '\n',
    )
    .join('')
  return {
    ...geometry,
    id: randomUUID(),
    workspaceId,
    expectedRevision,
    mpcManifestChecked: manifest !== undefined,
    summary: '宏摆位 · ' + args.action,
    validation,
    tclContent,
    status: 'pending',
  }
}

export async function eccProposal(
  turn: CopilotTurn,
  tool: 'ecc_project_configure' | 'ecc_tune_session',
  args: Record<string, unknown>,
): Promise<import('@ecos-studio/shared').CopilotEccProposal> {
  const tuning = tool === 'ecc_tune_session'
  const { workspaceId, projectId } = turn.context
  if (turn.policy === 'read-only' || (!tuning && turn.policy !== 'workspace-write'))
    throw Error('Insufficient ECC permissions for proposal.')
  if (
    !workspaceId ||
    args.action !== (tuning ? 'start' : 'configure') ||
    (args.projectId !== undefined &&
      args.projectId !== '.' &&
      args.projectId !== projectId) ||
    (args.workspaceId !== undefined && args.workspaceId !== workspaceId) ||
    JSON.stringify(args).length > 16384
  )
    throw Error('Proposal requires the active workspace and project.')
  const input: Record<string, unknown> = { ...args, workspaceId, projectId: '.' }
  delete input.confirmed
  if (tuning) {
    // ECC enforces the full input schema. Show effective defaults before the user commits resources.
    input.maxWallSec ??= LOCAL_SERVER_AUTOPILOT_BUDGET.maxWallSec
    input.maxRounds ??= 3
    input.candidatesPerRound ??= 2
    input.plannerMode = 'deterministic'
    for (const [field, max] of [
      ['maxRounds', 5],
      ['candidatesPerRound', 4],
      ['maxWallSec', 172800],
    ] as const) {
      const value = input[field]
      if (
        value !== undefined &&
        (typeof value !== 'number' ||
          !Number.isInteger(value) ||
          value < (field === 'maxWallSec' ? 60 : 1) ||
          value > max)
      )
        throw Error('Invalid ECC tuning budget.')
    }
  }
  return {
    id: randomUUID(),
    tool,
    args: input,
    expectedRevision: await turn.readWorkspaceRevision?.(),
    status: 'pending',
    summary: tuning
      ? '启动调优 · ' +
        input.maxRounds +
        ' 轮，每轮 ' +
        input.candidatesPerRound +
        ' 个候选'
      : '修改项目配置' + (input.runFlow ? '并运行流程' : ''),
  }
}
