import { relative, resolve } from 'node:path'
import {
  parsePersistedStepFailure,
  parsePersistedStepNotices,
  type PersistedStepFailure,
  type PersistedStepNotice,
  isAdvisoryChecklistStep,
  isObsoleteFlowStepName,
  normalizeFlowState,
  reconcileAdvisoryChecklistFindings,
  reconcileAdvisoryStepChecklistStatus,
  parseRuntimeSeconds,
  type ChecklistFinding,
  type EngineeringSnapshotValidationResult,
  type ProjectManifest,
  type ReadSection,
  type WorkspaceChecklistSummary,
  type WorkspaceConfigurationSummary,
  type WorkspaceFlowSummary,
  type WorkspaceOverviewIdentity,
} from '@ecos-studio/shared'
import { floorplanSettings } from './aiRunner/floorplanSettings'

function stringValue(record: Record<string, unknown> | null, key: string): string {
  const value = record?.[key]
  return typeof value === 'string' ? value : ''
}

function firstStringValue(
  record: Record<string, unknown> | null,
  keys: readonly string[],
): string {
  for (const key of keys) {
    const value = stringValue(record, key)
    if (value) return value
  }
  return ''
}

function firstFiniteNumber(
  record: Record<string, unknown> | null,
  keys: readonly string[],
): number | null {
  for (const key of keys) {
    const value = finiteNumber(record?.[key])
    if (value !== null) return value
  }
  return null
}

function finiteNumber(value: unknown): number | null {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
    return null
  }
  const number = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(number) ? number : null
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

export function pathsEqual(left: string, right: string): boolean {
  return relative(resolve(left), resolve(right)) === ''
}

export function configurationSection(
  snapshot: EngineeringSnapshotValidationResult | null,
): ReadSection<WorkspaceConfigurationSummary> {
  if (!snapshot?.ok) {
    return {
      status: 'unavailable',
      issues: [snapshot?.issue ?? { code: 'WORKSPACE_CONFIGURATION_UNAVAILABLE' }],
    }
  }
  const parameters = snapshot.snapshot.parameters
  const siteWidthDbu = finiteNumber(parameters.site_width_dbu)
  const die = record(parameters.die) ?? record(parameters.Die)
  const canonicalDie = record(parameters.die_area)
  const core = record(parameters.core) ?? record(parameters.Core)
  const mpc = record(parameters.mpc) ?? record(parameters.MPC)
  const template = record(mpc?.template) ?? record(mpc?.core_template)
  const settings = floorplanSettings(undefined, parameters)
  const ports = Array.isArray(template?.ports)
    ? template.ports.flatMap((value) => {
        const port = record(value)
        const name = stringValue(port, 'name').trim()
        return name
          ? [
              {
                name,
                direction: stringValue(port, 'direction').trim() || '--',
                dataType: stringValue(port, 'data_type').trim() || '--',
                width: finiteNumber(port?.width),
                info: stringValue(port, 'info').trim(),
              },
            ]
          : []
      })
    : []
  return {
    status: 'ready',
    data: {
      pdk: firstStringValue(parameters, ['pdk', 'PDK']),
      design: firstStringValue(parameters, ['design', 'Design']),
      topModule: firstStringValue(parameters, ['top_module', 'Top module']),
      dieArea:
        firstFiniteNumber(die, ['area', 'Area']) ??
        firstFiniteNumber(canonicalDie, ['area', 'Area']) ??
        finiteNumber(parameters.die_area),
      coreUtilization:
        settings.plannedCoreUtil ??
        firstFiniteNumber(canonicalDie, ['utilization', 'utilitization']) ??
        firstFiniteNumber(core, ['utilization', 'utilitization', 'Utilitization']) ??
        finiteNumber(parameters.core_utilization),
      ...(settings.fixedOutline || template ? { fixedOutline: true } : {}),
      ...(siteWidthDbu !== null && siteWidthDbu > 0 ? { siteWidthDbu } : {}),
      maxFanout: firstFiniteNumber(parameters, ['max_fanout', 'Max fanout']),
      clock: firstStringValue(parameters, ['clock', 'Clock']),
      frequencyMaxMhz: firstFiniteNumber(parameters, [
        'frequency_max',
        'Frequency max [MHz]',
      ]),
      mpcDisplayName: stringValue(mpc, 'display_name').trim() || null,
      mpcConstraints: template
        ? {
            minimumArea: finiteNumber(template.minimum_area),
            maximumArea: finiteNumber(template.maximum_area),
            maximumCellCount: finiteNumber(template.maximum_cell_num),
            ports,
          }
        : null,
    },
    issues: [],
  }
}

type LiveFlowStepsInput = ReadonlyArray<{
  name: string
  state: string
  failure?: PersistedStepFailure
  notices?: PersistedStepNotice[]
  runtime?: string
  peakMemory?: number
  tool?: string
}>

function projectLiveFlowSteps(
  liveSteps: LiveFlowStepsInput,
): WorkspaceFlowSummary['steps'] {
  return liveSteps.flatMap((step, order) => {
    if (!step || typeof step.name !== 'string') return []
    if (isObsoleteFlowStepName(step.name)) return []
    const failure = step.failure
    const notices = step.notices
    const toolId = typeof step.tool === 'string' ? step.tool : ''
    const runtimeSeconds = parseRuntimeSeconds(String(step.runtime ?? ''))
    const peakMemoryMb = finiteNumber(step.peakMemory)
    const state = normalizeFlowState(String(step.state ?? ''), failure)
    return [
      {
        ...(failure && { failure }),
        ...(notices?.length && { notices }),
        stepId: step.name,
        order,
        name: step.name,
        state,
        ...(toolId ? { toolId } : {}),
        ...(runtimeSeconds === null ? {} : { runtimeSeconds }),
        ...(peakMemoryMb === null ? {} : { peakMemoryMb }),
      },
    ]
  })
}

export function flowSection(
  snapshot: EngineeringSnapshotValidationResult | null,
  liveFlow?: {
    steps: LiveFlowStepsInput
  },
): ReadSection<WorkspaceFlowSummary> {
  if (!snapshot?.ok) {
    const issue = snapshot?.issue ?? { code: 'WORKSPACE_FLOW_UNAVAILABLE' }
    const fallbackSteps = liveFlow?.steps.length
      ? projectLiveFlowSteps(liveFlow.steps)
      : []
    if (fallbackSteps.length) {
      return {
        status: 'partial',
        data: { steps: fallbackSteps },
        issues: [issue],
      }
    }
    return {
      status: 'unavailable',
      issues: [issue],
    }
  }
  const flow = snapshot.sections.flow
  if (flow.status !== 'ready' && flow.status !== 'partial') {
    const fallbackSteps = liveFlow?.steps.length
      ? projectLiveFlowSteps(liveFlow.steps)
      : []
    if (fallbackSteps.length) {
      return {
        status: 'partial',
        data: { steps: fallbackSteps },
        issues: flow.issues,
      }
    }
    return { status: flow.status, issues: flow.issues }
  }
  const steps = record(flow.data)?.steps
  if (!Array.isArray(steps)) {
    return { status: 'error', issues: [{ code: 'WORKSPACE_FLOW_INVALID' }] }
  }
  const checklistSection = snapshot.sections.checklist
  const liveSteps = new Map(liveFlow?.steps.map((step) => [step.name, step]))
  return {
    status: 'ready',
    data: {
      steps: steps.flatMap((value, order) => {
        const step = record(value)
        if (!step || typeof step.name !== 'string') return []
        if (isObsoleteFlowStepName(step.name)) return []
        const liveStep = liveSteps.get(step.name)
        const failure = liveStep
          ? liveStep.failure
          : parsePersistedStepFailure(step.failure)
        const notices = liveStep
          ? liveStep.notices
          : parsePersistedStepNotices(step.notices)
        const toolId = liveStep?.tool ?? (typeof step.tool === 'string' ? step.tool : '')
        const runtimeSeconds = parseRuntimeSeconds(
          String(liveStep?.runtime ?? step.runtime ?? ''),
        )
        const peakMemoryMb = finiteNumber(
          liveStep?.peakMemory ??
            step['peak memory (mb)'] ??
            record(step.info)?.['peak memory (mb)'],
        )
        const checklistStatusRecord = record(step.checklist_status)
        const checklist = record(step.checklist)
        const state = normalizeFlowState(
          String(liveStep?.state ?? step.state ?? ''),
          failure,
        )
        const rawChecklistStatus =
          stringValue(checklistStatusRecord, 'status') || stringValue(checklist, 'status')
        const checklistStatus =
          checklistSection.status === 'ready' || checklistSection.status === 'partial'
            ? reconcileAdvisoryStepChecklistStatus(
                step.name,
                state,
                rawChecklistStatus,
                checklistSection.data.items,
              )
            : rawChecklistStatus
        return [
          {
            ...(failure && { failure }),
            ...(notices?.length && { notices }),
            stepId: step.name,
            order,
            name: step.name,
            state,
            ...(toolId ? { toolId } : {}),
            ...(runtimeSeconds === null ? {} : { runtimeSeconds }),
            ...(peakMemoryMb === null ? {} : { peakMemoryMb }),
            ...(['passed', 'blocked', 'attention', 'unknown'].includes(checklistStatus)
              ? {
                  checklistStatus:
                    checklistStatus as WorkspaceFlowSummary['steps'][number]['checklistStatus'],
                }
              : {}),
          },
        ]
      }),
    },
    issues: [],
  }
}

function checklistFinding(item: {
  id: string
  title: string
  state: string
  blocked: boolean
  step: string
  category: string
  summary: string
}): ChecklistFinding {
  // The v6 checklist projection carries display fields only; evidence and
  // source stay in the workspace checklist.json and load through the artifact
  // channel on demand.
  return {
    id: item.id,
    step: item.step,
    category: item.category,
    state: item.state,
    blocked: item.blocked,
    title: item.title,
    summary: item.summary,
  }
}

function reconcileFinding(
  finding: ChecklistFinding,
  successfulSteps: ReadonlySet<string>,
): ChecklistFinding {
  if (
    isAdvisoryChecklistStep(finding.step) ||
    finding.category !== 'flow' ||
    finding.state !== 'failed' ||
    !successfulSteps.has(finding.step.trim().toLowerCase())
  ) {
    return finding
  }
  return {
    ...finding,
    blocked: false,
    state: 'pass',
    reconciled: {
      previousState: 'failed',
      committedFlowState: 'Success',
    },
  }
}

export function checklistSection(
  snapshot: EngineeringSnapshotValidationResult | null,
  flow: ReadSection<WorkspaceFlowSummary>,
): ReadSection<WorkspaceChecklistSummary> {
  if (!snapshot?.ok) {
    return {
      status: 'unavailable',
      issues: [snapshot?.issue ?? { code: 'WORKSPACE_CHECKLIST_UNAVAILABLE' }],
    }
  }
  const section = snapshot.sections.checklist
  if (section.status !== 'ready' && section.status !== 'partial') {
    return { status: 'error', issues: [{ code: 'WORKSPACE_CHECKLIST_INVALID' }] }
  }
  const successfulSteps = new Set(
    (flow.status === 'ready' || flow.status === 'partial' ? flow.data.steps : [])
      .filter((step) => step.state === 'succeeded')
      .map((step) => step.name.trim().toLowerCase()),
  )
  return {
    status: 'ready',
    data: {
      findings: reconcileAdvisoryChecklistFindings(
        section.data.items.map((item) =>
          reconcileFinding(checklistFinding(item), successfulSteps),
        ),
        successfulSteps,
      ),
    },
    issues: [],
  }
}

export function identityFromManifest(
  workspaceRoot: string,
  manifest: ProjectManifest | null,
): WorkspaceOverviewIdentity {
  const workspace = manifest?.workspaces.find((candidate) =>
    pathsEqual(candidate.workspace_path, workspaceRoot),
  )
  return {
    ...(manifest ? { projectId: manifest.project_id, projectName: manifest.name } : {}),
    ...(workspace
      ? { workspaceId: workspace.workspace_id, workspaceName: workspace.name }
      : {
          workspaceName:
            workspaceRoot.split(/[\\/]/).filter(Boolean).pop() ?? 'Workspace',
        }),
    ...(manifest?.qor_baseline?.workspace_id
      ? { baselineWorkspaceId: manifest.qor_baseline.workspace_id }
      : {}),
  }
}
