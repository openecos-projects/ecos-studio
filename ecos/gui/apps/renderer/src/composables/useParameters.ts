import { normalizeFrontendDesignKind, type FrontendDesignKind } from '@ecos-studio/shared'
import { ref, reactive, watch, getCurrentScope, onScopeDispose } from 'vue'
import { useWorkspace } from './useWorkspace'
import { getWorkspaceRuntimeSnapshotApi } from '@/api/workspaceResources'
import { resolveProjectPathAccess } from '@/utils/projectFs'
import { readProjectTextFile } from '@/utils/projectFiles'
import { useWorkspaceLifecycle } from './useWorkspaceLifecycle'
import { isFlowExecutionActiveForWorkspace } from './useFlowRunner'

// ============ 类型定义 ============
// 与 ecc/chipcompiler/data/parameter.py 中 ICS55_PARAMETERS_TEMPLATE 及 workspace 写入的 PDK Root 对齐

/** parameters.json 磁盘结构（ICS55 扁平模板 + 可选 PDK Root） */
export interface ParametersData {
  frontend_design_kind?: FrontendDesignKind
  PDK: string
  Design: string
  design?: string
  description?: string
  'Design Tool'?: string
  'Top module': string
  top_module?: string
  Die: {
    Size: number[]
    Area?: number
  }
  Core: {
    Size: number[]
    Area?: number
    'Bounding box': string
    Utilitization: number
    Margin: [number, number]
    'Aspect ratio': number
  }
  'Max fanout': number
  'Target density': number
  'Target overflow': number
  'Global right padding': number
  'Cell padding sites'?: number
  'Cell padding x': number
  'Routability opt flag': number
  Clock: string
  clock?: string
  'Frequency max [MHz]': number
  frequency_max?: number
  'Bottom layer': string
  'Top layer': string
  'PDK Root'?: string
  cpu_filelist?: string
  soc_filelist?: string
  soc_variant?: string
  soc_harness_id?: string
  soc_wrapper_id?: string
  soc_wrapper_contract?: string
  frontend_core_id?: string
  core_id?: string
  cpu_wrapper_id?: string
  cpu_wrapper_contract?: string
  cpu_socket_contract?: string
  cpu_wrapper_top?: string
  toolchain_id?: string
  test_suite_id?: string
  input_filelist?: string
  testbench_stimulus?: string
  testbench_reset?: string
  testbench_reference?: string
  testbench_suite?: string
  testbench_strict?: boolean
  design_parameters?: string[]
  sim_program_names?: string[]
  sim_all_tests?: boolean
}

type ParameterRecord = Record<string, unknown>

/** 前端编辑用（驼峰） */
export interface FrontendConfigData {
  designKind?: FrontendDesignKind
  coreId: string
  cpuWrapperId: string
  cpuWrapperContract: string
  cpuSocketContract: string
  cpuWrapperTop: string
  socHarnessId: string
  socWrapperId: string
  socWrapperContract: string
  socVariant: string
  toolchainId: string
  testSuiteId: string
  cpuFilelist: string
  socFilelist: string
  inputFilelist: string
  testbenchStimulus?: string
  testbenchReset?: string
  testbenchReference?: string
  testbenchSuite?: string
  testbenchStrict?: boolean
  designParameters?: string[]
  simProgramNames: string[]
  simAllTests: boolean
}

export interface ConfigData {
  designTool: string
  description: string
  pdk: string
  pdkRoot: string
  design: string
  topModule: string
  die: { Size: number[]; area: number }
  core: {
    Size: number[]
    area: number
    boundingBox: string
    utilization: number
    margin: [number, number]
    aspectRatio: number
  }
  maxFanout: number
  targetDensity: number
  targetOverflow: number
  globalRightPadding: number
  cellPaddingSites?: number
  cellPaddingX: number
  routabilityOptFlag: boolean
  clock: string
  frequencyMax: number
  bottomLayer: string
  topLayer: string
  frontend: FrontendConfigData
}

// ============ 工具函数 ============

/** ICS55 routing is pinned to the MET2 through MET5 route window. */
const FIXED_BOTTOM_LAYER = 'MET2'
const FIXED_TOP_LAYER = 'MET5'

function getDefaultConfig(): ConfigData {
  return {
    designTool: 'backend',
    description: '',
    pdk: '',
    pdkRoot: '',
    design: '',
    topModule: '',
    die: { Size: [], area: 0 },
    core: {
      Size: [],
      area: 0,
      boundingBox: '',
      utilization: 0.4,
      margin: [2, 2],
      aspectRatio: 1,
    },
    maxFanout: 20,
    targetDensity: 0.3,
    targetOverflow: 0.1,
    globalRightPadding: 0,
    cellPaddingSites: undefined,
    cellPaddingX: 600,
    routabilityOptFlag: true,
    clock: '',
    frequencyMax: 100,
    bottomLayer: FIXED_BOTTOM_LAYER,
    topLayer: FIXED_TOP_LAYER,
    frontend: {
      coreId: '',
      cpuWrapperId: '',
      cpuWrapperContract: '',
      cpuSocketContract: '',
      cpuWrapperTop: '',
      socHarnessId: '',
      socWrapperId: '',
      socWrapperContract: '',
      socVariant: '',
      toolchainId: '',
      testSuiteId: '',
      cpuFilelist: '',
      socFilelist: '',
      inputFilelist: '',
      simProgramNames: [],
      simAllTests: false,
    },
  }
}

function normalizeDie(d: unknown): ParametersData['Die'] {
  if (!d || typeof d !== 'object') return { Size: [], Area: 0 }
  const o = d as Record<string, unknown>
  const size = o.Size ?? o.size
  const arr = Array.isArray(size) ? size.map(Number) : []
  return {
    Size: arr,
    Area: Number(o.Area ?? o.area ?? 0),
  }
}

function normalizeCore(c: unknown): ParametersData['Core'] {
  if (!c || typeof c !== 'object') {
    return {
      Size: [],
      Area: 0,
      'Bounding box': '',
      Utilitization: 0.4,
      Margin: [2, 2],
      'Aspect ratio': 1,
    }
  }
  const o = c as Record<string, unknown>
  const size = o.Size ?? o.size
  const arr = Array.isArray(size) ? size.map(Number) : []
  const margin = o.Margin ?? o.margin
  let m: [number, number] = [2, 2]
  if (Array.isArray(margin) && margin.length >= 2) {
    m = [Number(margin[0]), Number(margin[1])]
  }
  return {
    Size: arr,
    Area: Number(o.Area ?? o.area ?? 0),
    'Bounding box': String(o['Bounding box'] ?? o.bounding_box ?? ''),
    Utilitization: Number(
      o.Utilization ?? o.utilization ?? o.Utilitization ?? o.utilitization ?? 0.4,
    ),
    Margin: m,
    'Aspect ratio': Number(o['Aspect ratio'] ?? o.aspect_ratio ?? 1),
  }
}

function normalizeStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => String(item)).filter((item) => item.length > 0)
    : []
}

export function parametersHaveChipIdentity(
  data: Partial<ParametersData> | Record<string, unknown> | null | undefined,
): boolean {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return false
  const record = data as Record<string, unknown>
  const identityValues = [
    record.PDK,
    record.pdk,
    record.Design,
    record.design,
    record['Top module'],
    record.topModule,
    record.Clock,
    record.clock,
  ]
  if (identityValues.some((value) => String(value ?? '').trim())) return true
  const die = record.Die ?? record.die
  if (!die || typeof die !== 'object' || Array.isArray(die)) return false
  const area = Number(
    (die as { Area?: unknown; area?: unknown }).Area ??
      (die as { area?: unknown }).area ??
      0,
  )
  return Number.isFinite(area) && area > 0
}

function normalizeParametersData(raw: ParameterRecord | ParametersData): ParametersData {
  const record = raw as ParameterRecord
  const block = record.placeopt ?? record.place ?? record.dreamplace
  const placement =
    block && typeof block === 'object' && !Array.isArray(block)
      ? (block as ParameterRecord)
      : {}

  const sites =
    placement.cell_padding_sites ??
    record['Cell padding sites'] ??
    record.cell_padding_sites
  return {
    PDK: String(record.PDK ?? record.pdk ?? ''),
    Design: String(record.Design ?? record.design ?? ''),
    design: record.design != null ? String(record.design) : undefined,
    description: record.description != null ? String(record.description) : undefined,
    'Design Tool':
      record['Design Tool'] != null ? String(record['Design Tool']) : undefined,
    'Top module': String(record['Top module'] ?? record.top_module ?? ''),
    top_module: record.top_module != null ? String(record.top_module) : undefined,
    Die: normalizeDie(record.Die ?? record.die),
    Core: normalizeCore(record.Core ?? record.core),
    'Max fanout': Number(record['Max fanout'] ?? record.max_fanout ?? 20),
    'Target density': Number(
      placement.target_density ??
        record['Target density'] ??
        record.target_density ??
        0.3,
    ),
    'Target overflow': Number(
      placement.stop_overflow ??
        placement.target_overflow ??
        record['Target overflow'] ??
        record.target_overflow ??
        0.1,
    ),
    'Global right padding': Number(
      record['Global right padding'] ?? record.global_right_padding ?? 0,
    ),
    'Cell padding sites': sites == null ? undefined : Number(sites),
    'Cell padding x': Number(
      placement.cell_padding_x ??
        record['Cell padding x'] ??
        record.cell_padding_x ??
        600,
    ),
    'Routability opt flag': Number(
      placement.routability_opt_flag ??
        placement.routability_opt ??
        record['Routability opt flag'] ??
        record.routability_opt_flag ??
        1,
    ),
    Clock: String(record.Clock ?? record.clock ?? ''),
    clock: record.clock != null ? String(record.clock) : undefined,
    'Frequency max [MHz]': Number(
      record['Frequency max [MHz]'] ?? record.frequency_max ?? 100,
    ),
    frequency_max:
      record.frequency_max != null ? Number(record.frequency_max) : undefined,
    'Bottom layer': String(
      record['Bottom layer'] ?? record.bottom_layer ?? FIXED_BOTTOM_LAYER,
    ),
    'Top layer': String(record['Top layer'] ?? record.top_layer ?? FIXED_TOP_LAYER),
    'PDK Root':
      record['PDK Root'] != null || record.pdk_root != null
        ? String(record['PDK Root'] ?? record.pdk_root)
        : undefined,
    cpu_filelist: record.cpu_filelist != null ? String(record.cpu_filelist) : undefined,
    soc_filelist: record.soc_filelist != null ? String(record.soc_filelist) : undefined,
    soc_variant: record.soc_variant != null ? String(record.soc_variant) : undefined,
    soc_harness_id:
      record.soc_harness_id != null ? String(record.soc_harness_id) : undefined,
    soc_wrapper_id:
      record.soc_wrapper_id != null ? String(record.soc_wrapper_id) : undefined,
    soc_wrapper_contract:
      record.soc_wrapper_contract != null
        ? String(record.soc_wrapper_contract)
        : undefined,
    frontend_design_kind: normalizeFrontendDesignKind(record.frontend_design_kind),
    frontend_core_id:
      record.frontend_core_id != null ? String(record.frontend_core_id) : undefined,
    core_id: record.core_id != null ? String(record.core_id) : undefined,
    cpu_wrapper_id:
      record.cpu_wrapper_id != null ? String(record.cpu_wrapper_id) : undefined,
    cpu_wrapper_contract:
      record.cpu_wrapper_contract != null
        ? String(record.cpu_wrapper_contract)
        : undefined,
    cpu_socket_contract:
      record.cpu_socket_contract != null ? String(record.cpu_socket_contract) : undefined,
    cpu_wrapper_top:
      record.cpu_wrapper_top != null ? String(record.cpu_wrapper_top) : undefined,
    toolchain_id: record.toolchain_id != null ? String(record.toolchain_id) : undefined,
    test_suite_id:
      record.test_suite_id != null ? String(record.test_suite_id) : undefined,
    input_filelist:
      record.input_filelist != null ? String(record.input_filelist) : undefined,
    testbench_stimulus: String(record.testbench_stimulus ?? ''),
    testbench_reset: String(record.testbench_reset ?? ''),
    testbench_reference: String(record.testbench_reference ?? ''),
    testbench_suite: String(record.testbench_suite ?? ''),
    testbench_strict: ['true', '1'].includes(
      String(record.testbench_strict).toLowerCase(),
    ),
    design_parameters: normalizeStringArray(record.design_parameters),
    sim_program_names: normalizeStringArray(record.sim_program_names),
    sim_all_tests: Boolean(record.sim_all_tests),
  }
}

export function parseParametersData(fileContent: string): ParametersData {
  const raw = JSON.parse(fileContent) as ParameterRecord
  return normalizeParametersData(raw)
}

export function transformParametersToConfig(data: ParametersData): ConfigData {
  return {
    designTool: data['Design Tool'] || 'backend',
    description: data.description || '',
    pdk: data.PDK || '',
    pdkRoot: data['PDK Root'] ?? '',
    design: data.Design || '',
    topModule: data['Top module'] || '',
    die: {
      Size: data.Die?.Size?.length ? [...data.Die.Size] : [],
      area: data.Die?.Area ?? 0,
    },
    core: {
      Size: data.Core?.Size?.length ? [...data.Core.Size] : [],
      area: data.Core?.Area ?? 0,
      boundingBox: data.Core?.['Bounding box'] || '',
      utilization: data.Core?.Utilitization ?? 0.4,
      margin: data.Core?.Margin ?? [2, 2],
      aspectRatio: data.Core?.['Aspect ratio'] ?? 1,
    },
    maxFanout: data['Max fanout'] ?? 20,
    targetDensity: data['Target density'] ?? 0.3,
    targetOverflow: data['Target overflow'] ?? 0.1,
    globalRightPadding: data['Global right padding'] ?? 0,
    cellPaddingSites: data['Cell padding sites'],
    cellPaddingX: data['Cell padding x'] ?? 600,
    routabilityOptFlag: !!data['Routability opt flag'],
    clock: data.Clock || '',
    frequencyMax: data['Frequency max [MHz]'] ?? 100,
    bottomLayer: FIXED_BOTTOM_LAYER,
    topLayer: FIXED_TOP_LAYER,
    frontend: {
      ...(data['Design Tool'] === 'frontend'
        ? { designKind: normalizeFrontendDesignKind(data.frontend_design_kind) }
        : {}),
      coreId: data.frontend_core_id || data.core_id || '',
      cpuWrapperId: data.cpu_wrapper_id || data.frontend_core_id || data.core_id || '',
      cpuWrapperContract: data.cpu_wrapper_contract || '',
      cpuSocketContract: data.cpu_socket_contract || '',
      cpuWrapperTop: data.cpu_wrapper_top || '',
      socHarnessId: data.soc_harness_id || '',
      socWrapperId: data.soc_wrapper_id || data.soc_harness_id || '',
      socWrapperContract: data.soc_wrapper_contract || '',
      socVariant: data.soc_variant || '',
      toolchainId: data.toolchain_id || '',
      testSuiteId: data.test_suite_id || '',
      cpuFilelist: data.cpu_filelist || '',
      socFilelist: data.soc_filelist || '',
      inputFilelist: data.input_filelist || '',
      ...(data.frontend_design_kind === 'generic_rtl'
        ? {
            testbenchStimulus: data.testbench_stimulus || '',
            testbenchReset: data.testbench_reset || '',
            testbenchReference: data.testbench_reference || '',
            testbenchSuite: data.testbench_suite || '',
            testbenchStrict: data.testbench_strict,
            designParameters: [...(data.design_parameters || [])],
          }
        : {}),
      simProgramNames: [...(data.sim_program_names || [])],
      simAllTests: Boolean(data.sim_all_tests),
    },
  }
}

// ============ Composable ============

/**
 * 参数配置管理 Hook
 * 负责从 parameters.json 加载配置参数并管理状态
 */
export function useParameters() {
  const { currentProject, resourceVersions, workspaceSession } = useWorkspace()
  const workspaceLifecycle = useWorkspaceLifecycle()

  const config = reactive<ConfigData>(getDefaultConfig())
  const isLoading = ref(false)
  const isLoaded = ref(false)
  const error = ref<string | null>(null)

  let originalConfig: string = ''
  let resolvedParametersPath: string = ''
  let parametersResourceToken = 0

  function fallbackParametersPath(projectPath: string): string {
    return `${projectPath}/home/parameters.json`
  }

  function advanceParametersResourceToken(): number {
    parametersResourceToken += 1
    return parametersResourceToken
  }

  function resetParametersState(): void {
    advanceParametersResourceToken()
    Object.assign(config, getDefaultConfig())
    originalConfig = ''
    resolvedParametersPath = ''
    isLoading.value = false
    isLoaded.value = false
  }

  function keepLastParametersDuringFlowReload(): boolean {
    if (!currentProject.value?.path) return false
    return (
      Boolean(originalConfig) &&
      isFlowExecutionActiveForWorkspace(currentProject.value.path)
    )
  }

  function applyParametersFileContent(fileContent: string): void {
    applyParametersData(parseParametersData(fileContent))
  }

  function isParametersRecord(
    value: unknown,
  ): value is ParametersData & Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  }

  function applyParametersData(
    parametersData: ParameterRecord | ParametersData,
  ): boolean {
    const normalizedParameters = normalizeParametersData(parametersData)
    console.log('Loaded parameters data:', normalizedParameters)

    const transformedConfig = transformParametersToConfig(normalizedParameters)
    const nextConfigSnapshot = JSON.stringify(transformedConfig)
    if (nextConfigSnapshot === originalConfig) {
      isLoaded.value = parametersHaveChipIdentity(normalizedParameters)
      return true
    }

    if (
      !parametersHaveChipIdentity(normalizedParameters) &&
      originalConfig &&
      parametersHaveChipIdentity(JSON.parse(originalConfig) as ConfigData)
    ) {
      console.warn('Ignoring empty parameters payload to keep last chip identity')
      return false
    }

    Object.assign(config, transformedConfig)
    isLoaded.value = parametersHaveChipIdentity(normalizedParameters)
    console.log('Loaded config:', config)
    originalConfig = JSON.stringify(config)

    console.log('Parameters loaded:', config)
    return true
  }

  async function reloadParametersFromKnownPathIfRunning(): Promise<boolean> {
    const projectPath = currentProject.value?.path
    if (!projectPath || !isFlowExecutionActiveForWorkspace(projectPath)) return false

    const sessionId = workspaceLifecycle.currentSessionId.value
    isLoading.value = true
    error.value = null
    const loadResourceToken = advanceParametersResourceToken()

    try {
      const workspaceHandle = workspaceSession?.value?.workspaceId ?? ''
      const isBackendWorkspace =
        currentProject.value?.designTool === 'backend' ||
        (currentProject.value?.designTool !== 'frontend' && Boolean(workspaceHandle))
      if (isBackendWorkspace) {
        if (!workspaceHandle) throw new Error('ECC Workspace session is unavailable.')
        const snapshot = await workspaceLifecycle.runForSession(sessionId, () =>
          getWorkspaceRuntimeSnapshotApi(workspaceHandle),
        )
        if (snapshot === undefined && !workspaceLifecycle.isCurrentSession(sessionId)) {
          return true
        }
        if (
          snapshot &&
          isParametersRecord(snapshot.parameters) &&
          parametersHaveChipIdentity(snapshot.parameters) &&
          loadResourceToken === parametersResourceToken
        ) {
          applyParametersData(snapshot.parameters)
          return true
        }
        if (!keepLastParametersDuringFlowReload()) {
          throw new Error('ECC Workspace Parameters are unavailable.')
        }
        return true
      }

      // Do not fall back to NFS while a GUI-originated flow is running. A
      // missing snapshot keeps the last stable parameters until the next ECC
      // event rather than adding foreground file I/O to the render path.
      if (keepLastParametersDuringFlowReload()) return true

      const knownPath = resolvedParametersPath || fallbackParametersPath(projectPath)
      const resolvedPath = await workspaceLifecycle.runForSession(sessionId, () =>
        resolveProjectPathAccess(knownPath),
      )
      if (resolvedPath === undefined && !workspaceLifecycle.isCurrentSession(sessionId))
        return true
      if (!resolvedPath) {
        if (keepLastParametersDuringFlowReload()) return true
        resetParametersState()
        return true
      }

      const fileContent = await workspaceLifecycle.runForSession(sessionId, () =>
        readProjectTextFile(resolvedPath),
      )
      if (fileContent === undefined && !workspaceLifecycle.isCurrentSession(sessionId))
        return true
      if (fileContent === undefined) return true
      if (loadResourceToken !== parametersResourceToken) return true

      resolvedParametersPath = resolvedPath
      applyParametersFileContent(fileContent)
      return true
    } catch (err) {
      if (!workspaceLifecycle.isCurrentSession(sessionId)) return true
      console.error('Failed to reload running flow parameters:', err)
      if (!keepLastParametersDuringFlowReload() && !originalConfig) {
        error.value = err instanceof Error ? err.message : String(err)
        resetParametersState()
      }
      return true
    } finally {
      if (workspaceLifecycle.isCurrentSession(sessionId)) {
        isLoading.value = false
      }
    }
  }

  function stopRunningFlowParametersPoll(): void {
    // Compatibility hook: GUI runtime updates are event driven.
  }

  function startRunningFlowParametersPoll(): void {
    // GUI-originated flow changes arrive as runtime snapshots/events. Keeping a
    // timer here would turn NFS latency into periodic renderer work.
  }

  async function loadParameters(): Promise<void> {
    if (!currentProject.value?.path) {
      console.warn('Cannot load parameters: no project is open')
      resetParametersState()
      return
    }
    if (originalConfig && (await reloadParametersFromKnownPathIfRunning())) return

    const sessionId = workspaceLifecycle.currentSessionId.value
    isLoading.value = true
    error.value = null
    resolvedParametersPath = ''
    const loadResourceToken = advanceParametersResourceToken()

    try {
      const projectPath = currentProject.value.path
      const parametersPath = fallbackParametersPath(projectPath)
      const workspaceHandle = workspaceSession?.value?.workspaceId ?? ''
      const isBackendWorkspace =
        currentProject.value?.designTool === 'backend' ||
        (currentProject.value?.designTool !== 'frontend' && Boolean(workspaceHandle))
      if (isBackendWorkspace) {
        if (!workspaceHandle) throw new Error('ECC Workspace session is unavailable.')
        const snapshot = await workspaceLifecycle.runForSession(sessionId, () =>
          getWorkspaceRuntimeSnapshotApi(workspaceHandle),
        )
        if (snapshot === undefined && !workspaceLifecycle.isCurrentSession(sessionId)) {
          return
        }
        if (
          snapshot &&
          isParametersRecord(snapshot.parameters) &&
          parametersHaveChipIdentity(snapshot.parameters)
        ) {
          if (loadResourceToken !== parametersResourceToken) return
          resolvedParametersPath = parametersPath
          applyParametersData(snapshot.parameters)
          return
        }
        throw new Error('ECC Workspace Parameters are unavailable.')
      }
      const resolvedPath = await workspaceLifecycle.runForSession(sessionId, () =>
        resolveProjectPathAccess(parametersPath),
      )
      if (resolvedPath === undefined && !workspaceLifecycle.isCurrentSession(sessionId))
        return
      console.log('Loading parameters from:', resolvedPath ?? parametersPath)
      if (!resolvedPath) {
        if (keepLastParametersDuringFlowReload() || originalConfig) return
        resetParametersState()
        return
      }

      const fileContent = await workspaceLifecycle.runForSession(sessionId, () =>
        readProjectTextFile(resolvedPath),
      )
      if (fileContent === undefined && !workspaceLifecycle.isCurrentSession(sessionId))
        return
      if (fileContent === undefined) return

      if (loadResourceToken !== parametersResourceToken) return
      resolvedParametersPath = resolvedPath

      applyParametersFileContent(fileContent)
    } catch (err) {
      if (!workspaceLifecycle.isCurrentSession(sessionId)) return
      console.error('Failed to load parameters:', err)
      error.value = err instanceof Error ? err.message : String(err)
      if (!originalConfig) {
        resetParametersState()
      }
    } finally {
      if (workspaceLifecycle.isCurrentSession(sessionId)) {
        isLoading.value = false
      }
    }
  }

  async function refreshParameters(): Promise<void> {
    if (await reloadParametersFromKnownPathIfRunning()) return
    await loadParameters()
  }

  watch(
    () => currentProject.value?.path,
    async (newPath) => {
      stopRunningFlowParametersPoll()
      if (newPath) {
        await loadParameters()
      } else {
        resetParametersState()
      }
    },
    { immediate: true },
  )

  watch(
    () => workspaceLifecycle.currentSessionId.value,
    (sessionId, previousSessionId) => {
      if (sessionId === previousSessionId) return
      advanceParametersResourceToken()
      isLoading.value = false
    },
    { flush: 'sync' },
  )

  watch(
    () => [resourceVersions.value.parameters, resourceVersions.value.all],
    async () => {
      await refreshParameters()
    },
  )

  if (getCurrentScope()) {
    const stopFlowExecutionWatch = watch(
      () => isFlowExecutionActiveForWorkspace(currentProject.value?.path),
      (active) => {
        if (active) {
          startRunningFlowParametersPoll()
        } else {
          stopRunningFlowParametersPoll()
        }
      },
      { immediate: true },
    )

    onScopeDispose(() => {
      stopFlowExecutionWatch()
      stopRunningFlowParametersPoll()
    })
  }

  return {
    config,
    isLoading,
    isLoaded,
    error,
    loadParameters,
    refreshParameters,
  }
}
