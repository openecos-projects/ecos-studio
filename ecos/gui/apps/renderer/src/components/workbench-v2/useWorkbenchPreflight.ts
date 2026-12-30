import { computed, ref, watch, type Ref } from 'vue'
import type { WorkspaceConfigurationSummary } from '@ecos-studio/shared'
import {
  getWorkspaceRuntimeSnapshotApi,
  readWorkspaceParametersResourceApi,
} from '@/api/workspaceResources'
import { readWorkspaceStepOutputsApi } from '@/api/workspace'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { discoverProjectForWorkspace } from '@/utils/projectManagementRead'
import { useWorkspace } from '@/composables/useWorkspace'
import { workspaceReconfigureInitialConfig } from '@/utils/workspaceReconfigure'
import { getOptionalDesktopApi } from '@/platform/desktop'
import { buildPreRunIssues, type PreRunConfiguration } from './preRunChecks'
import { useWorkbenchI18n } from './workbenchV2I18n'

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}
function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : []
}
function numeric(value: unknown): number | undefined {
  const parsed = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}
function hasCompleteMacroPlacements(value: unknown): boolean {
  if (!Array.isArray(value) || value.length === 0) return false
  return value.every((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const item = entry as Record<string, unknown>
    return (
      Boolean(text(item.instance)) &&
      numeric(item.x) !== undefined &&
      numeric(item.y) !== undefined
    )
  })
}

export function useWorkbenchPreflight(
  path: Readonly<Ref<string | undefined>>,
  config: Readonly<Ref<WorkspaceConfigurationSummary | undefined>>,
  freshness: Readonly<Ref<string | undefined>>,
  macroGate: Readonly<Ref<boolean>>,
) {
  const { workspaceSession } = useWorkspace()
  const { label } = useWorkbenchI18n()
  const manifest = ref<Awaited<ReturnType<typeof discoverProjectForWorkspace>>>(null)
  const inputs = ref<PreRunConfiguration>({})
  const workspaceParams = ref<Record<string, unknown>>({})
  const loading = ref(false)
  let generation = 0
  async function read() {
    const request = ++generation
    const directory = path.value
    if (!directory || !getOptionalDesktopApi()) return
    loading.value = true
    // Share one deadline across initial IPC and the dependent SDC read.
    const deadline = Promise.withResolvers<null>()
    const timer = setTimeout(() => deadline.resolve(null), 10_000)
    function optional<T>(load: () => Promise<T> | null) {
      return Promise.race([Promise.resolve().then(load), deadline.promise]).catch(
        () => null,
      )
    }
    try {
      const [projectData, values, outputs, snapshot] = await Promise.all([
        optional(() => discoverProjectForWorkspace(directory)),
        optional(() => readWorkspaceParametersResourceApi()),
        optional(() => readWorkspaceStepOutputsApi(directory)),
        optional(() =>
          workspaceSession.value.workspaceId
            ? getWorkspaceRuntimeSnapshotApi(workspaceSession.value.workspaceId)
            : null,
        ),
      ])
      if (request !== generation) return
      const base = projectData?.base_design
      const spec = snapshot?.configuration?.workspaceSpec
      const model = snapshot?.configuration
        ? workspaceReconfigureInitialConfig(snapshot, directory, null)
        : null
      const bindings = snapshot?.configuration?.workspaceBindings.pdk as
        | { root?: unknown }
        | undefined
      const sdc = outputs?.sdc
      const sdcPath = base?.sdc?.trim() || (sdc?.exists ? sdc.path : undefined)
      const sdcText = sdcPath
        ? await optional(() =>
            readOptionalProjectTextFile(sdcPath, {
              projectPath: base?.sdc?.trim() ? projectData?.root_path : directory,
            }),
          )
        : null
      if (request !== generation) return
      manifest.value = projectData
      const mode =
        text(spec?.inputMode) ??
        text(values?._input_mode) ??
        text(values?.design_input_mode)
      const def = text(values?.origin_def) ?? base?.origin_def
      const netlist = text(values?.origin_verilog) ?? base?.origin_verilog
      const nestedMacro =
        values?.macro && typeof values.macro === 'object'
          ? (values.macro as Record<string, unknown>)
          : null
      const modelMacro =
        model?.parameters?.macro && typeof model.parameters.macro === 'object'
          ? (model.parameters.macro as Record<string, unknown>)
          : null
      const specParams = record(spec?.parameters)
      const nestedCore = record(values?.core)
      const nestedStepParams = record(values?.step_params)
      const placementStepParams = record(nestedStepParams.placement)
      const coreUtil =
        model?.parameters?.utilization ??
        numeric(specParams['floorplan.core_util']) ??
        numeric(values?.['floorplan.core_util']) ??
        numeric(nestedCore.utilization) ??
        numeric(nestedCore.utilitization)
      const targetDensity =
        model?.parameters?.target_density ??
        numeric(specParams['placement:place.target_density']) ??
        numeric(specParams['place.target_density']) ??
        numeric(placementStepParams['place.target_density']) ??
        numeric(values?.['place.target_density'])
      const parallelCorners =
        model?.parameters?.sta_max_parallel_corners ??
        numeric(specParams['sta.max_parallel_corners'])
      const maxFanout =
        model?.parameters?.max_fanout ?? numeric(specParams['cts.max_fanout'])
      const frequencyMhz =
        config.value?.frequencyMaxMhz ??
        model?.parameters?.frequency_max ??
        numeric(specParams['design.frequency_mhz']) ??
        numeric(values?.frequency_max ?? values?.['design.frequency_mhz'])
      workspaceParams.value = {
        ...specParams,
        ...(projectData?.mpc ||
        def?.trim() ||
        config.value?.fixedOutline ||
        model?.parameters?.die_area_mode === 'width_height'
          ? { fixedFrame: true }
          : {}),
        ...(coreUtil !== undefined ? { 'floorplan.core_util': coreUtil } : {}),
        ...(targetDensity !== undefined
          ? {
              'place.target_density': targetDensity,
              'placement:place.target_density': targetDensity,
            }
          : {}),
        ...(parallelCorners !== undefined
          ? { 'sta.max_parallel_corners': parallelCorners }
          : {}),
        ...(maxFanout !== undefined ? { 'cts.max_fanout': maxFanout } : {}),
        ...(frequencyMhz !== undefined ? { 'design.frequency_mhz': frequencyMhz } : {}),
      }
      inputs.value = {
        pdk:
          config.value?.pdk ||
          text(model?.pdk) ||
          text(values?.pdk) ||
          text(values?.PDK) ||
          base?.pdk,
        pdkResolved:
          typeof values?.pdk_resolved === 'boolean'
            ? values.pdk_resolved
            : snapshot?.configuration
              ? Boolean(text(bindings?.root))
              : undefined,
        pdkRoot: text(bindings?.root) ?? base?.pdk_root,
        topModule:
          config.value?.topModule ||
          text(model?.parameters?.top_module) ||
          text(values?.top_module) ||
          base?.top_module,
        rtlFilelist:
          text(model?.filelist) ??
          text(values?.file_list) ??
          text(values?.filelist) ??
          base?.filelist,
        rtlSources: [
          ...strings(model?.rtl_list),
          ...strings(values?.rtl_list),
          ...strings(base?.rtl_list),
        ],
        inputMode:
          mode === 'def' || (!mode && def)
            ? 'def'
            : mode === 'post_synthesis' || mode === 'postSynthesis' || (!mode && netlist)
              ? 'postSynthesis'
              : 'rtl',
        clock: config.value?.clock || text(values?.clock) || base?.clock,
        frequencyMhz:
          config.value?.frequencyMaxMhz ??
          Number(values?.frequency_max ?? values?.['design.frequency_mhz']),
        hasExecutedSteps: snapshot?.flow?.steps?.length
          ? snapshot.flow.steps.some(
              (step) => !['Unstart', 'Skipped'].includes(step.state),
            )
          : undefined,
        manualMacroGate:
          model?.parameters?.manual_macro_placement === true ||
          modelMacro?.manual_placement === true ||
          values?.['macro.manual_placement'] === true ||
          values?.manual_macro_placement === true ||
          nestedMacro?.manual_placement === true,
        hasConfiguredMacroPlacements: hasCompleteMacroPlacements(
          nestedMacro?.placements ??
            modelMacro?.placements ??
            values?.['macro.placements'] ??
            specParams['macro.placements'],
        ),
        dieAreaMode:
          model?.parameters?.die_area_mode === 'width_height'
            ? 'width_height'
            : model?.parameters?.die_area_mode
              ? 'utilization_margin'
              : undefined,
        coreUtil,
        targetDensity,
        sdcText,
      }
    } finally {
      clearTimeout(timer)
      if (request === generation) loading.value = false
    }
  }
  watch(
    [path, () => workspaceSession.value.workspaceId],
    () => {
      manifest.value = null
      inputs.value = {}
      workspaceParams.value = {}
      loading.value = false
      void read()
    },
    { immediate: true },
  )
  const checks = computed(() =>
    buildPreRunIssues(
      {
        ...inputs.value,
        pdk: config.value?.pdk || inputs.value.pdk,
        topModule: config.value?.topModule || inputs.value.topModule,
        clock: config.value?.clock || inputs.value.clock,
        frequencyMhz: config.value?.frequencyMaxMhz ?? inputs.value.frequencyMhz,
        freshness: freshness.value,
        manualMacroGate: macroGate.value || inputs.value.manualMacroGate,
      },
      label,
    ),
  )
  return { checks, loading, manifest, read, inputs, workspaceParams }
}
