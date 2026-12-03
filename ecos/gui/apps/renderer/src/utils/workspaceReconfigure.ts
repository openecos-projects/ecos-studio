import {
  isObsoleteFlowStepName,
  type EccWorkspaceRuntimeSnapshot,
} from '@ecos-studio/shared'
import type { WorkspaceConfig } from '@/types'
import type { ProjectRouteContext } from '@/utils/projectManifestRegistration'
import type { WorkspaceWizardInitialConfig } from '@/utils/workspaceNavigation'

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function number(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function records(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.map(record).filter((item) => Object.keys(item).length)
    : []
}

export function normalizeWorkspaceFlowConfig(
  flowText: string | null,
): NonNullable<WorkspaceConfig['flow_config']> {
  let flowJson: Record<string, unknown> = {}
  try {
    flowJson = record(JSON.parse(flowText ?? '{}'))
  } catch {
    // Legacy workspaces without a usable flow ledger retain the default range.
  }
  const steps = Array.isArray(flowJson?.steps)
    ? flowJson.steps
        .map((step) => {
          if (typeof step === 'string') return step
          return text(record(step).name)
        })
        .filter((step): step is string => step.trim() !== '')
    : []
  const normalizedSteps = steps.length > 0 ? steps : ['Synthesis', 'Harden']
  const execution = record(record(flowJson.options).execution)

  return {
    start_step: normalizedSteps[0],
    end_step: normalizedSteps[normalizedSteps.length - 1],
    steps: normalizedSteps,
    ...(typeof execution?.step_subprocess === 'boolean'
      ? { step_subprocess: execution.step_subprocess }
      : {}),
  }
}

export function workspaceReconfigureInitialConfig(
  snapshot: EccWorkspaceRuntimeSnapshot,
  workspacePath: string,
  projectContext: ProjectRouteContext | null,
): WorkspaceWizardInitialConfig {
  const configuration = snapshot.configuration
  if (!configuration) throw new Error('ECC Workspace configuration is unavailable.')

  const spec = record(configuration.workspaceSpec)
  const bindings = record(configuration.workspaceBindings)
  const design = record(spec.design)
  const pdk = record(spec.pdk)
  const flow = record(spec.flow)
  const parameters = record(snapshot.parameters)
  const inputBindings = record(bindings.inputs)
  const pdkBindings = record(bindings.pdk)
  const inputs = records(spec.inputs)
  const pdkFiles = records(pdk.files)
  const pathForInputRole = (role: string) => {
    const ref = inputs.find((item) => item.role === role)
    return text(inputBindings[text(ref?.inputId)])
  }
  const pathsForInputRole = (role: string) =>
    inputs
      .filter((item) => item.role === role)
      .map((item) => text(inputBindings[text(item.inputId)]))
      .filter(Boolean)
  const pathsForPdkRole = (role: string) =>
    pdkFiles
      .filter((item) => item.role === role)
      .map((item) => text(record(pdkBindings.files)[text(item.fileId)]))
      .filter(Boolean)
  const steps = snapshot.flow.steps
    .map((step) => step.name)
    .filter((step) => step && !isObsoleteFlowStepName(step))
  const coreMargin = Array.isArray(parameters['floorplan.core_margin'])
    ? parameters['floorplan.core_margin'].filter(
        (value): value is number => typeof value === 'number',
      )
    : []
  const placement = record(record(parameters.step_params).placement)
  const dieWidth = number(parameters['floorplan.die_builder.die_size.width_micron']) ?? 0
  const dieHeight =
    number(parameters['floorplan.die_builder.die_size.height_micron']) ?? 0
  const overrides = record(snapshot.parameters.pdk_overrides)
  const pdkMode =
    pdk.mode === 'manual' || (overrides.tech && overrides.lefs && overrides.libs)
      ? 'manual'
      : 'default'
  const overridePaths = (key: string, role: string) => {
    const paths = overrides[key]
    const values =
      typeof paths === 'string'
        ? [paths]
        : Array.isArray(paths)
          ? paths.filter((path): path is string => typeof path === 'string')
          : []
    return values.length
      ? values.map((path) =>
          path.startsWith('/') ? path : `${text(pdkBindings.root)}/${path}`,
        )
      : pathsForPdkRole(role)
  }

  return {
    directory: workspacePath,
    lockProjectContext: Boolean(projectContext),
    lockWorkspaceDirectory: true,
    replaceExistingWorkspace: true,
    reconfigureWorkspace: true,
    savedPrimaryClocks: text(record(snapshot.parameters.sdc).primary_clocks),
    standaloneWorkspace: !projectContext,
    pdk: text(pdk.familyId) || 'ics55',
    pdk_root: text(pdkBindings.root),
    parameters: {
      design: text(design.name),
      top_module: text(design.topModule),
      clock: text(design.clockPort),
      die_area_mode:
        parameters['floorplan.die_builder.mode'] === 'die_size'
          ? 'width_height'
          : 'utilization_margin',
      die_width: dieWidth,
      die_height: dieHeight,
      frequency_max: number(parameters['design.frequency_mhz']),
      utilization: number(parameters['floorplan.core_util']),
      margin: coreMargin[0],
      max_fanout: number(parameters['cts.max_fanout']),
      target_density: number(
        placement['place.target_density'] ??
          parameters['placement:place.target_density'] ??
          parameters['place.target_density'],
      ),
      target_overflow: number(
        placement['place.stop_overflow'] ??
          parameters['placement:place.stop_overflow'] ??
          parameters['place.stop_overflow'] ??
          parameters['placement:place.target_overflow'] ??
          parameters['place.target_overflow'],
      ),
      manual_macro_placement: parameters['macro.manual_placement'] === true,
      replay_enabled: parameters['replay.enabled'] === true,
    } as WorkspaceConfig['parameters'],
    origin_def: pathForInputRole('def'),
    origin_verilog: pathForInputRole('netlist'),
    rtl_list: pathsForInputRole('rtl'),
    filelist: pathForInputRole('filelist'),
    design_input_mode: spec.inputMode === 'postSynthesis' ? 'post_synthesis' : 'rtl',
    // ECC's bound SDC is an executable corner output, never a project timing template.
    sdc: '',
    pdk_config_mode: pdkMode,
    pdk_config: {
      mode: pdkMode,
      tech_lef: overridePaths('tech', 'tech'),
      cell_lef: overridePaths('lefs', 'lef'),
      liberty: overridePaths('libs', 'liberty'),
    },
    pdk_json: '',
    flow_config: {
      start_step: text(flow.fromStepId) || steps[0] || 'synthesis',
      end_step: text(flow.throughStepId) || steps[steps.length - 1] || 'harden',
      steps,
      ...(typeof flow.stepSubprocess === 'boolean'
        ? { step_subprocess: flow.stepSubprocess }
        : {}),
    },
    project_context: projectContext
      ? {
          mode: 'select',
          project_name:
            projectContext.projectName ||
            projectContext.projectRoot.split('/').filter(Boolean).pop() ||
            '',
          project_root: projectContext.projectRoot,
          project_json_path: `${projectContext.projectRoot}/project.json`,
        }
      : undefined,
  }
}
