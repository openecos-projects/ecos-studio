import { statfs } from 'node:fs/promises'
import { availableParallelism, freemem } from 'node:os'
import {
  ECC_FLOW_STEPS,
  isRetiredEccFlowStep,
  normalizeFlowState,
  type ProjectManifest,
  persistedStepName,
  type CliInstallState,
  type EccWorkspaceRuntimeSnapshot,
  type ExperimentReadiness,
  type ExperimentScope,
  type PdkInstallationSnapshot,
} from '@ecos-studio/shared'
import {
  isHistoricalWorkspaceStep,
  workspaceEntryForDirectory,
} from './eccCli/persistedState'
import { workspaceSourceDigest } from './experimentDigest'
import { floorplanSettings } from './aiRunner/floorplanSettings'

interface Context {
  snapshot: EccWorkspaceRuntimeSnapshot
  installations: PdkInstallationSnapshot[]
  cli?: CliInstallState
  manifest?: ProjectManifest
  slimCandidates?: ExperimentReadiness['slimCandidates']
  runtimeEcc?: string
  emir?: { available: boolean; exploratory: boolean; technologyIsSynthetic: boolean }
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

const version = (value: unknown) =>
  typeof value === 'string' && /^v?\d[\d.]*([a-z]+\d+)?$/i.test(value) ? value : null
const knobs = [
  'floorplan.core_util',
  'place.target_density',
  'cts.max_fanout',
  'sta.max_parallel_corners',
  'timing_opt.hold_margin',
  'design.frequency_mhz',
]

function finite(value: unknown) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
const catalog = ECC_FLOW_STEPS.map(persistedStepName)
const checks = ['lec', 'post_route_lec', 'lvs', 'drc', 'antenna_check', 'sta', 'emir']
function step(value: unknown) {
  if (typeof value !== 'string') return []
  const name = persistedStepName(value)
  if (typeof name !== 'string') return []
  const anchor = name.startsWith('lec@') ? name.slice(4) : name
  return isRetiredEccFlowStep(anchor) || catalog.includes(anchor) ? [name] : []
}

function describe({ snapshot, installations, manifest, emir }: Context) {
  const entry = manifest ? workspaceEntryForDirectory(manifest, snapshot.directory) : null
  const spec = snapshot.configuration?.workspaceSpec ?? {}
  const bindings = snapshot.configuration?.workspaceBindings ?? {}
  const root = record(bindings.pdk).root
  const installation = installations.find((item) => item.root === root)
  const params: Record<string, unknown> = {
    ...snapshot.parameters,
    ...entry?.parameter_patch,
    ...record(spec.parameters),
  }
  const design = record(spec.design)
  const readings = snapshot.engineeringSnapshot?.metrics ?? []
  function metric(extreme: 'min' | 'max', ...ids: string[]) {
    const values = readings
      .filter((m) => ids.includes(m.id) && Number.isFinite(m.value))
      .map((m) => m.value)
    return values.length ? Math[extreme](...values) : null
  }
  const max = (...ids: string[]) => metric('max', ...ids)
  const min = (...ids: string[]) => metric('min', ...ids)
  const flow = record(spec.flow)
  const skipped = new Set(
    [
      ...list(record(entry).skip_steps),
      ...list(flow.skipSteps),
      ...list(flow.skip_steps),
      ...list(flow.disabledSteps),
      ...list(params.skip_steps),
      ...list(params['flow.skip_steps']),
      ...snapshot.flow.steps.filter((s) => /^skipped$/i.test(s.state)).map((s) => s.name),
    ].flatMap(step),
  )
  const steps = snapshot.flow.steps.flatMap((s) =>
    step(s.name).map((stepId) => ({
      stepId,
      state: /^reused$/i.test(s.state) ? 'succeeded' : normalizeFlowState(s.state),
    })),
  )
  const from = step(entry?.start_step ?? flow.fromStepId)[0] ?? steps[0]?.stepId
  const to = step(entry?.end_step ?? flow.throughStepId)[0] ?? steps.at(-1)?.stepId
  const first = catalog.indexOf(from)
  const last = catalog.indexOf(to)
  const planned =
    first >= 0 && last >= first
      ? catalog.slice(first, last + 1).filter((id) => id !== 'lec')
      : []
  const activeSteps = (steps.length ? steps.map((s) => s.stepId) : planned).filter(
    (id) => !skipped.has(id),
  )
  // ECC can remove disabled steps from the persisted ledger altogether.
  if (steps.length && !list(record(entry).skip_steps).length && !skipped.size)
    for (const name of planned) if (!activeSteps.includes(name)) skipped.add(name)
  const synthetic =
    emir?.technologyIsSynthetic === true ||
    max('emir_technology_is_synthetic') === 1 ||
    Object.entries(params).some(
      ([key, value]) =>
        /emir/i.test(key) && typeof value === 'string' && /synthetic/i.test(value),
    )
  const scope: ExperimentScope = {
    activeSteps,
    skippedSteps: [...skipped],
    missingChecks: checks.filter((name) => !activeSteps.includes(name)),
    emir: !activeSteps.includes('emir')
      ? 'excluded'
      : synthetic
        ? 'synthetic'
        : emir?.exploratory
          ? 'exploratory'
          : emir?.available
            ? 'reported'
            : 'unverified',
  }
  return {
    spec,
    entry,
    design,
    installation,
    scope,
    params,
    min,
    max,
    steps,
    from,
    to,
    synthetic,
  }
}

export function diskPressure(
  blocks: number,
  available: number,
): Pick<ExperimentReadiness, 'diskUsedPercent' | 'diskWatermark'> {
  if (
    !Number.isFinite(blocks) ||
    !Number.isFinite(available) ||
    blocks <= 0 ||
    available < 0 ||
    available > blocks
  )
    return { diskUsedPercent: null, diskWatermark: null }
  const diskUsedPercent = ((blocks - available) * 100) / blocks
  return {
    diskUsedPercent,
    diskWatermark:
      diskUsedPercent >= 85 ? 'red' : diskUsedPercent >= 70 ? 'yellow' : 'green',
  }
}

export async function experimentReadiness(
  context: Context | Promise<Context>,
): Promise<ExperimentReadiness> {
  // Include ownership, snapshot and inventory lookups in the same deadline.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      Promise.resolve(context).then(readResources),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Local resource check timed out.')),
          12000,
        )
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

async function readResources(context: Context): Promise<ExperimentReadiness> {
  const { snapshot, cli } = context
  const { spec, design, params, installation, scope, max } = describe(context)
  const disk = await statfs(context.manifest?.root_path ?? snapshot.directory).catch(
    () => null,
  )
  return {
    ...scope,
    resumeStep: snapshot.flow.steps.some(isHistoricalWorkspaceStep)
      ? undefined
      : snapshot.flow.steps
          .filter(
            (s) => !/^(success|succeeded|completed?|reused|warning)$/i.test(s.state),
          )
          .flatMap((s) => step(s.name))
          .find((name) => scope.activeSteps.includes(name)),
    cores: availableParallelism(),
    freeRamBytes: freemem(),
    ...diskPressure(disk?.blocks ?? 0, disk?.bavail ?? 0),
    slimCandidates: context.slimCandidates ?? [],
    freeDiskBytes: disk ? disk.bavail * disk.bsize : null,
    cells: max('synthesis_cell_count') ?? max('cell_count', 'std_cell_count'),
    fixedFrame: floorplanSettings(context.manifest, params).fixedOutline,
    gateEquivalents:
      max('gate_equivalent_nand2', 'synthesis_gate_equivalents', 'gate_equivalents') ??
      finite(params.gateEquivalentNand2) ??
      finite(params.gate_equivalents),
    largeDesignHint: [design.name, design.topModule, params.top_module].some(
      (name) => typeof name === 'string' && /picorv32|tpu/i.test(name),
    ),
    hardMacros:
      (max('macro_count', 'placed_macros', 'unplaced_macros') ?? 0) > 0 ||
      params['macro.manual_placement'] === true ||
      list(spec.inputs).some((input) => /macro/i.test(String(record(input).role))),
    ecc: cli?.status ?? 'unknown',
    pdk: installation?.readiness ?? 'unverified',
  }
}

// Keep this public allowlist and Markdown layout aligned with ecc_web/workspaceReceipt.
async function workspaceReceipt(context: Context) {
  const { snapshot, manifest } = context
  const {
    spec,
    entry,
    installation,
    scope,
    params: overrides,
    min,
    max,
    from,
    to,
    steps,
    synthetic,
  } = describe(context)
  const engineering = snapshot.engineeringSnapshot
  const sourceDigest = await workspaceSourceDigest(snapshot.directory, manifest).catch(
    () => null,
  )
  const params: Record<string, number> = {}
  const core = finite(
    overrides['floorplan.core_util'] ??
      record(overrides.core).utilization ??
      record(overrides.core).utilitization,
  )
  const freq = finite(overrides['design.frequency_mhz'] ?? overrides.frequency_max)
  const fanout = finite(overrides['cts.max_fanout'] ?? overrides.max_fanout)
  if (core !== null) params['floorplan.core_util'] = core
  if (freq !== null && !overrides['flow.no_clock'] && !overrides.no_clock)
    params['design.frequency_mhz'] = freq
  if (fanout !== null) params['cts.max_fanout'] = fanout
  const stepId = (id: string) => step(id)[0]
  for (const [key, value] of Object.entries(overrides)) {
    const parts = key.split(':')
    if (
      parts.length > 2 ||
      !knobs.includes(parts.at(-1)!) ||
      (parts.length === 2 && stepId(parts[0]) !== parts[0])
    )
      continue
    if (typeof value === 'number' && Number.isFinite(value)) params[key] = value
  }

  const { activeSteps, skippedSteps } = scope
  const pdk =
    installation?.familyId ?? record(spec.pdk).familyId ?? manifest?.base_design.pdk
  const emirScope = skippedSteps.includes('emir')
    ? 'skipped'
    : synthetic
      ? 'synthetic EMIR · 仅供探索'
      : context.emir?.exploratory
        ? 'exploratory'
        : context.emir?.available
          ? 'reported'
          : 'unverified'
  const freshness = !engineering
    ? 'unknown'
    : engineering.stalePredecessor
      ? engineering.metrics.length
        ? 'mixed'
        : 'stale'
      : 'current'
  return {
    schemaVersion: 'ecc-experiment-receipt-v1',
    sourceDigest,
    sourceScope:
      'workspace origin · sorted relative path + NUL + byte count + NUL + source bytes',
    versions: {
      runtimeEcc: version(context.runtimeEcc ?? context.cli?.installedVersion),
      pdk: pdk === 'ics55' ? 'ics55' : null,
      pdkVersion: version(
        installation?.version ??
          record(spec.pdk).version ??
          manifest?.base_design.pdk_requirement?.version,
      ),
    },
    params,
    forkFrom: step(entry?.branch_from?.source_step)[0] || null,
    from: from || null,
    to: to || null,
    activeSteps,
    skippedSteps,
    stepStates: steps.flatMap((s) =>
      stepId(s.stepId) ? [{ step: stepId(s.stepId), state: s.state }] : [],
    ),
    summary: {
      qor: finite(engineering?.qorSnapshotExtension?.score) ?? max('qor_score'),
      staSetupWns: min('sta_setup_wns', 'setup_wns'),
      staHoldWns: min('sta_hold_wns', 'hold_wns'),
      drcCount: max('drc_count'),
      lvsCount: max('lvs_count'),
      dieArea: max('die_area', 'die_area_um2'),
      verifiedSignoffFmaxMhz: null,
    },
    evidenceScope: {
      freshness,
      emir: emirScope,
      flowSource: steps.length ? 'workspace' : 'planned range only',
      disclaimer: '工作区实验记录，非流片签核。null、未运行及跳过的检查均不代表通过。',
    },
    reproduce: {
      cli:
        'ecc run --project . --workspace <workspace-id>' +
        (from ? ' --from ' + from : '') +
        (to ? ' --to ' + to : ''),
      web: '在同版本工程副本中核对源码摘要、时钟和 PDK，按参数、跳过步骤及范围派生工作区后运行。',
    },
  }
}

function receiptMarkdown(r: Awaited<ReturnType<typeof workspaceReceipt>>) {
  return [
    '# ECC 实验回执',
    r.schemaVersion,
    '',
    r.evidenceScope.disclaimer,
    '## 源码与版本',
    r.sourceDigest ?? '快照摘要不可用',
    r.sourceScope,
    'ECC ' +
      (r.versions.runtimeEcc ?? '未知') +
      ' · PDK ' +
      (r.versions.pdk ?? '未知') +
      ' ' +
      (r.versions.pdkVersion ?? '未知'),
    '## 流程与证据',
    '范围 ' + [r.from, r.to].join(' → ') + ' · ' + r.evidenceScope.flowSource,
    '派生起点 ' + (r.forkFrom ?? '无'),
    '启用 ' + (r.activeSteps.join(' → ') || '未知'),
    '跳过 ' + (r.skippedSteps.join(', ') || '未列出'),
    'EMIR ' + r.evidenceScope.emir + ' · ' + r.evidenceScope.freshness,
    ...r.stepStates.map((s) => '- ' + s.step + ' · ' + s.state),
    '## 参数与 QoR / STA / DRC / LVS / Area',
    ...Object.entries({ ...r.params, ...r.summary }).map(
      ([key, value]) => '- ' + key + ' = ' + (value ?? 'null'),
    ),
    '## 复现',
    r.reproduce.web,
    '`' + r.reproduce.cli + '`',
    '',
  ].join('\n')
}

export async function exportReceipt(context: Context) {
  const receipt = await workspaceReceipt(context)
  return {
    json: JSON.stringify(receipt, null, 2) + '\n',
    markdown: receiptMarkdown(receipt),
  }
}
