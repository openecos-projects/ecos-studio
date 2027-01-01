import {
  WORKSPACE_FLOW_DEFAULTS,
  workspaceFlowOverrides,
  type EccWorkspaceRuntimeSnapshot,
} from '@ecos-studio/shared'
import { backendWorkspaceOptions } from '@/api/workspace'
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

export function workspaceReconfigureOptions(
  config: WorkspaceConfig,
  directory: string,
  parameterDisplayIndex: Record<string, string> | null,
) {
  const draft = backendWorkspaceOptions(config, directory, parameterDisplayIndex)
  if (!config.updateBaseline) return draft

  // Update retains its PDK; the manual resource lists in the wizard are for display.
  delete draft.eccPdkConfig
  // Project both sides through the same runtime catalog before comparing aliases.
  const before = backendWorkspaceOptions(
    { ...config, parameters: config.updateBaseline.parameters },
    directory,
    parameterDisplayIndex,
    'baseline',
  ).workspaceSpec.parameters as Record<string, unknown>
  const after = draft.workspaceSpec.parameters as Record<string, unknown>
  draft.workspaceSpec.parameters = Object.fromEntries(
    Object.entries(after).filter(
      ([key, value]) => JSON.stringify(before[key]) !== JSON.stringify(value),
    ),
  )
  return draft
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
  const parameters = record(spec.parameters)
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
    .filter((step) => step && step.toLowerCase() !== 'fixfanout')
  const coreMargin = Array.isArray(parameters['floorplan.core_margin'])
    ? parameters['floorplan.core_margin'].filter(
        (value): value is number => typeof value === 'number',
      )
    : []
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
        parameters['placement:place.target_density'] ??
          parameters['place.target_density'],
      ),
      target_overflow: number(
        parameters['placement:place.target_overflow'] ??
          parameters['placement:place.stop_overflow'] ??
          parameters['place.target_overflow'] ??
          parameters['place.stop_overflow'],
      ),
      ...WORKSPACE_FLOW_DEFAULTS,
      ...workspaceFlowOverrides(parameters),
      sta_max_parallel_corners:
        number(
          parameters['sta.max_parallel_corners'] ?? parameters.sta_max_parallel_corners,
        ) ?? WORKSPACE_FLOW_DEFAULTS.sta_max_parallel_corners,
      manual_macro_placement: parameters['macro.manual_placement'] === true,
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
      start_step: text(flow.fromStepId) || steps[0] || 'Synthesis',
      end_step: text(flow.throughStepId) || steps[steps.length - 1] || 'Harden',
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
