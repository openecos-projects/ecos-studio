import {
  eccFlowStepKey,
  activeFlowStepRegistry,
  isLegacyFlowStep,
  isRetiredEccFlowStep,
  sameProjectManifestFlowStep,
} from '@ecos-studio/shared'

export enum CMDEnum {
  catalog_list = 'catalog_list',
  validate_frontend_config = 'validate_frontend_config',
  create_workspace = 'create_workspace',
  load_workspace = 'load_workspace',
  rtl2gds = 'rtl2gds',
  run_step = 'run_step',
  get_info = 'get_info',
  refresh_config = 'refresh_config',
  reset_flow = 'reset_flow',
}

// get_info command 的 id 枚举
export enum InfoEnum {
  views = 'views',
  layout = 'layout',
  metrics = 'metrics',
  subflow = 'subflow',
  analysis = 'analysis',
  maps = 'maps',
  checklist = 'checklist',
  sta = 'sta',
  config = 'config',
  frontend_detail = 'frontend_detail',
}

export enum FrontendStepEnum {
  PREPARE = 'prepare',
  REVIEW = 'review',
  ELAB = 'elab',
  LINT = 'lint',
  SIM = 'sim',
}

export enum StepEnum {
  RTL2GDS = 'RTL2GDS',
  INIT = 'Init',
  SYNTHESIS = 'Synthesis',
  FLOORPLAN = 'Floorplan',
  PRE_FLOORPLAN = 'preFloorplan',
  MACRO_PLACEMENT = 'macroPlacement',
  POST_FLOORPLAN = 'postFloorplan',
  PREPLACE = 'preplace',
  PLACEMENT = 'place',
  DIFF_OPT = 'diff_opt',
  DIFF_SIZING = 'diff_sizing',
  CTS = 'CTS',
  TIMING_OPT = 'Timing optimization',
  LEGALIZATION = 'legalization',
  ROUTING = 'route',
  FILLER = 'filler',
  LEC = 'lec',
  POST_ROUTE_LEC = 'postRouteLec',
  GDS = 'GDS',
  SIGNOFF = 'Signoff',
  HARDEN = 'Harden',
  STA = 'sta',
  POWER_ANALYSIS = 'powerAnalysis',
  DRC = 'drc',
  ANTENNA_CHECK = 'antennaCheck',
  LVS = 'lvs',
  RCX = 'RCX',
  ABSTRACT_LEF = 'Abstract lef',
  EMIR = 'emir',
}

/**
 * Steps that cannot start a flow: LEC compares the golden netlist against a
 * later one, so starting a workspace at it would let ECC self-compare the
 * origin netlist. Membership comes from the registry's flowStartDisabled flag;
 * every spelling the registry knows (persisted and pre-rename) is included
 * because consumers match set membership exactly.
 */
export const FLOW_START_DISABLED_STEPS: ReadonlySet<string> = new Set(
  activeFlowStepRegistry
    .filter((step) => step.flowStartDisabled)
    .flatMap((step) => [...step.eccNames, ...step.aliases]),
)

// Retired placement substages share the Place manifest card. Check the
// persisted name before collapsing it into a canonical UI family.
export function isHistoricalStep(id: string | undefined): boolean {
  if (!id) return false
  const name = id.trim().replace(/^lec@/i, '')
  return (
    isRetiredEccFlowStep(name) ||
    isLegacyFlowStep(name) ||
    ['diffopt', 'diffsizing', 'preplacement', 'legalize'].includes(eccFlowStepKey(name))
  )
}

/** 步骤元数据配置 */
export interface StepMetadata {
  /** 显示标签 */
  label: string
  /** 图标类名 (remix icon) */
  icon: string
  /** 路由路径 (用于 URL) */
  path: string
  /** 是否在侧边栏显示 */
  showInSidebar: boolean
  /** 分组: setup=设置页面, run=运行步骤 */
  group: 'setup' | 'run'
}

/** 所有步骤的元数据映射 */
export const STEP_METADATA: Record<string, StepMetadata> = {
  // 设置页面
  home: {
    label: 'Dashboard',
    icon: 'ri-home-4-line',
    path: 'home',
    showInSidebar: true,
    group: 'setup',
  },
  tech: {
    label: 'Tech',
    icon: 'ri-database-2-line',
    path: 'tech',
    showInSidebar: false,
    group: 'setup',
  },
  // 运行步骤 (key 为 flow.json 中的 step.name 小写)
  [StepEnum.SYNTHESIS.toLowerCase()]: {
    label: 'Synthesis',
    icon: 'ri-node-tree',
    path: StepEnum.SYNTHESIS,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.FLOORPLAN.toLowerCase()]: {
    label: 'Floorplan',
    icon: 'ri-layout-4-line',
    path: StepEnum.FLOORPLAN,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.PRE_FLOORPLAN.toLowerCase()]: {
    label: 'Pre Floorplan',
    icon: 'ri-layout-4-line',
    path: StepEnum.PRE_FLOORPLAN,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.MACRO_PLACEMENT.toLowerCase()]: {
    label: 'Macro Placement',
    icon: 'ri-layout-4-line',
    path: StepEnum.MACRO_PLACEMENT,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.POST_FLOORPLAN.toLowerCase()]: {
    label: 'Post Floorplan',
    icon: 'ri-layout-4-line',
    path: StepEnum.POST_FLOORPLAN,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.PREPLACE.toLowerCase()]: {
    label: 'Preplace',
    icon: 'ri-focus-2-line',
    path: StepEnum.PREPLACE,
    showInSidebar: false,
    group: 'run',
  },
  [StepEnum.PLACEMENT.toLowerCase()]: {
    label: 'Place',
    icon: 'ri-focus-2-line',
    path: StepEnum.PLACEMENT,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.DIFF_OPT]: {
    label: 'Diff Opt',
    icon: 'ri-focus-2-line',
    path: StepEnum.DIFF_OPT,
    showInSidebar: false,
    group: 'run',
  },
  [StepEnum.DIFF_SIZING.toLowerCase()]: {
    label: 'Diff Sizing',
    icon: 'ri-focus-2-line',
    path: StepEnum.DIFF_SIZING,
    showInSidebar: false,
    group: 'run',
  },
  [StepEnum.CTS.toLowerCase()]: {
    label: 'CTS',
    icon: 'ri-git-merge-line',
    path: StepEnum.CTS,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.LEGALIZATION.toLowerCase()]: {
    label: 'Legalization',
    icon: 'ri-check-double-line',
    path: StepEnum.LEGALIZATION,
    showInSidebar: false,
    group: 'run',
  },
  [StepEnum.TIMING_OPT.toLowerCase()]: {
    label: 'Timing optimization',
    icon: 'ri-speed-up-line',
    path: StepEnum.TIMING_OPT,
    showInSidebar: false,
    group: 'run',
  },
  [StepEnum.ROUTING.toLowerCase()]: {
    label: 'Route',
    icon: 'ri-route-line',
    path: StepEnum.ROUTING,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.DRC.toLowerCase()]: {
    label: 'DRC',
    icon: 'ri-checkbox-circle-line',
    path: StepEnum.DRC,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.ANTENNA_CHECK.toLowerCase()]: {
    label: 'Antenna Check',
    icon: 'ri-shield-check-line',
    path: StepEnum.ANTENNA_CHECK,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.LVS.toLowerCase()]: {
    label: 'LVS',
    icon: 'ri-exchange-line',
    path: StepEnum.LVS,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.FILLER.toLowerCase()]: {
    label: 'Filler',
    icon: 'ri-grid-fill',
    path: StepEnum.FILLER,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.POST_ROUTE_LEC.toLowerCase()]: {
    label: 'Post-Route LEC',
    icon: 'ri-equal-line',
    path: StepEnum.POST_ROUTE_LEC,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.LEC.toLowerCase()]: {
    label: 'LEC',
    icon: 'ri-equal-line',
    path: StepEnum.LEC,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.STA.toLowerCase()]: {
    label: 'STA',
    icon: 'ri-pulse-line',
    path: StepEnum.STA,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.POWER_ANALYSIS.toLowerCase()]: {
    label: 'Power Analysis',
    icon: 'ri-flashlight-line',
    path: StepEnum.POWER_ANALYSIS,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.EMIR.toLowerCase()]: {
    label: 'EMIR',
    icon: 'ri-flashlight-line',
    path: StepEnum.EMIR,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.GDS.toLowerCase()]: {
    label: 'GDS',
    icon: 'ri-file-download-line',
    path: StepEnum.GDS,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.SIGNOFF.toLowerCase()]: {
    label: 'Signoff',
    icon: 'ri-verified-badge-line',
    path: StepEnum.SIGNOFF,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.HARDEN.toLowerCase()]: {
    label: 'Harden',
    icon: 'ri-shield-check-line',
    path: StepEnum.HARDEN,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.RCX.toLowerCase()]: {
    label: 'RCX',
    icon: 'ri-flashlight-line',
    path: StepEnum.RCX,
    showInSidebar: true,
    group: 'run',
  },
  [StepEnum.ABSTRACT_LEF.toLowerCase()]: {
    label: 'AbsLef',
    icon: 'ri-file-text-line',
    path: StepEnum.ABSTRACT_LEF,
    showInSidebar: false,
    group: 'run',
  },
  [FrontendStepEnum.PREPARE]: {
    label: 'Prepare',
    icon: 'ri-file-list-3-line',
    path: FrontendStepEnum.PREPARE,
    showInSidebar: true,
    group: 'run',
  },
  [FrontendStepEnum.REVIEW]: {
    label: 'RTL Review',
    icon: 'ri-search-eye-line',
    path: FrontendStepEnum.REVIEW,
    showInSidebar: true,
    group: 'run',
  },
  [FrontendStepEnum.ELAB]: {
    label: 'Elab',
    icon: 'ri-node-tree',
    path: FrontendStepEnum.ELAB,
    showInSidebar: true,
    group: 'run',
  },
  [FrontendStepEnum.LINT]: {
    label: 'Lint',
    icon: 'ri-bug-line',
    path: FrontendStepEnum.LINT,
    showInSidebar: true,
    group: 'run',
  },
  [FrontendStepEnum.SIM]: {
    label: 'Sim',
    icon: 'ri-play-circle-line',
    path: FrontendStepEnum.SIM,
    showInSidebar: true,
    group: 'run',
  },
}

/**
 * 根据步骤名称获取元数据
 * @param stepName flow.json 中的 step.name、路由 path，或侧栏显示 label
 */
export function getStepMetadata(stepName: string): StepMetadata | undefined {
  const key = stepName.trim().toLowerCase()
  if (!key) return undefined
  return (
    STEP_METADATA[key] ??
    Object.values(STEP_METADATA).find(
      (meta) =>
        meta.label.toLowerCase() === key ||
        eccFlowStepKey(meta.path) === eccFlowStepKey(key),
    )
  )
}

/** True when both names refer to the same flow step, including display labels. */
export function sameFlowStepName(left: string, right: string): boolean {
  const a = left.trim()
  const b = right.trim()
  if (!a || !b) return false
  if (a.toLowerCase() === b.toLowerCase()) return true
  const leftMeta = getStepMetadata(left)
  const rightMeta = getStepMetadata(right)
  if (leftMeta && rightMeta) return leftMeta.path === rightMeta.path
  return sameProjectManifestFlowStep(a, b)
}

/**
 * True when an ECC catalog `appliesTo` name belongs to a persisted flow step.
 *
 * Catalog entries still say `floorplan`, but rtl2gds persists that shared
 * config on `preFloorplan` rather than a `Floorplan` step.
 */
export function catalogAppliesToFlowStep(appliesTo: string, stepPath: string): boolean {
  return appliesTo
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .some(
      (target) =>
        sameFlowStepName(target, stepPath) ||
        (sameFlowStepName(target, StepEnum.FLOORPLAN) &&
          sameFlowStepName(stepPath, StepEnum.PRE_FLOORPLAN)),
    )
}

const STEP_TOOL_LABELS: Record<string, string> = {
  ecc: 'ECC',
  placeopt: 'PlaceOpt',
  'ecc-placeopt': 'PlaceOpt',
  dreamplace: 'DreamPlace',
  yosys: 'Yosys',
  yosys_lec: 'Yosys LEC',
  kepler_formal: 'Kepler Formal',
  lec_dual: 'Dual LEC',
  klayout: 'KLayout',
  sizer: 'Sizer',
}

/** Display name for a flow step tool from flow.json. */
export function formatStepToolName(tool: string | undefined | null): string {
  const value = (tool ?? '').trim()
  if (!value) return ''
  return STEP_TOOL_LABELS[value.toLowerCase()] ?? value
}

export enum ResponseEnum {
  success = 'success',
  failed = 'failed',
  error = 'error',
  warning = 'warning',
}

export enum StateEnum {
  Invalid = 'Invalid',
  Unstart = 'Unstart',
  Success = 'Success',
  Ongoing = 'Ongoing',
  Pending = 'Pending',
  Imcomplete = 'Imcomplete',
  // Ignored = "Ignored",
}

export interface RequestData<T> {
  cmd: CMDEnum
  data: T
}

export interface ResponseData<T> {
  cmd: CMDEnum
  response: ResponseEnum
  data: T
  message: string[]
}
