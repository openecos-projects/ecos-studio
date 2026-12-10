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
  const loading = ref(false)
  let generation = 0
  async function read() {
    const request = ++generation
    const directory = path.value
    if (!directory || !getOptionalDesktopApi()) return
    loading.value = true
    try {
      const [project, parameters, outputs, runtime] = await Promise.allSettled([
        discoverProjectForWorkspace(directory),
        readWorkspaceParametersResourceApi(),
        readWorkspaceStepOutputsApi(directory),
        Promise.resolve().then(() =>
          workspaceSession.value.workspaceId
            ? getWorkspaceRuntimeSnapshotApi(workspaceSession.value.workspaceId)
            : null,
        ),
      ])
      const projectData = project.status === 'fulfilled' ? project.value : null
      const base = projectData?.base_design
      const snapshot = runtime.status === 'fulfilled' ? runtime.value : null
      const spec = snapshot?.configuration?.workspaceSpec
      const model = snapshot?.configuration
        ? workspaceReconfigureInitialConfig(snapshot, directory, null)
        : null
      const bindings = snapshot?.configuration?.workspaceBindings.pdk as
        | { root?: unknown }
        | undefined
      const values = parameters.status === 'fulfilled' ? parameters.value : null
      const sdc = outputs.status === 'fulfilled' ? outputs.value.sdc : null
      const sdcPath = base?.sdc?.trim() || (sdc?.exists ? sdc.path : undefined)
      const sdcText = sdcPath
        ? await readOptionalProjectTextFile(sdcPath, {
            projectPath: base?.sdc?.trim() ? projectData?.root_path : directory,
          }).catch(() => null)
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
        manualMacroGate:
          model?.parameters?.manual_macro_placement === true ||
          modelMacro?.manual_placement === true ||
          values?.['macro.manual_placement'] === true ||
          values?.manual_macro_placement === true ||
          nestedMacro?.manual_placement === true,
        sdcText,
      }
    } finally {
      if (request === generation) loading.value = false
    }
  }
  watch(
    [path, () => workspaceSession.value.workspaceId],
    () => {
      manifest.value = null
      inputs.value = {}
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
  return { checks, loading, manifest, read, inputs }
}
