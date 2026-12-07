import { ref, computed, shallowRef, watch, type Ref } from 'vue'
import {
  isWorkspaceRepairAction,
  type RemediationAction,
  type WorkspaceDiagnosticInput,
} from '@ecos-studio/shared'
import { useAskCopilot } from '@/composables/useAskCopilot'
import { getDesktopApi } from '@/platform/desktop'
import { useWorkspace } from '@/composables/useWorkspace'
import { useWorkbenchI18n } from './workbenchV2I18n'
import { diagnosticPrompt, type DiagnosticJump } from './diagnosticActions'
import type { FailureDiagnosis } from './failureDiagnosis'

export function useDiagnosticActions(options: {
  project: Readonly<Ref<string | null | undefined>>
  workspace: Readonly<Ref<string | undefined>>
  id: Readonly<Ref<string | undefined>>
  diagnosis: Readonly<Ref<FailureDiagnosis | undefined | null>>
  params: (step?: string) => void
  analysis: (step?: string) => void
  layout: (step: string) => Promise<boolean>
  macros: () => void
  createWorkspace: () => void
  resources: () => void
  doctor: () => void
  design: () => void
  source: (location: { file: string; line: number }) => void
  report: (e: unknown) => void
}) {
  const { label } = useWorkbenchI18n()
  const { showToast } = useWorkspace()
  const { askCopilot } = useAskCopilot()
  const repair = shallowRef<RemediationAction>()
  const configKey = ref<string>()
  const context = computed((): WorkspaceDiagnosticInput | undefined =>
    options.project.value && options.workspace.value
      ? {
          projectPath: options.project.value,
          workspacePath: options.workspace.value,
          workspaceId: options.id.value,
        }
      : undefined,
  )
  watch(
    context,
    () => {
      repair.value = undefined
      configKey.value = undefined
    },
    { flush: 'sync' },
  )
  function ask() {
    const d = options.diagnosis.value
    if (d)
      askCopilot({
        prompt: diagnosticPrompt(d, label),
        workspacePath: options.workspace.value,
        step: d.causeStep ?? d.step ?? undefined,
      })
  }
  function requireContext() {
    if (!context.value)
      options.report(label('Project workspace unavailable.', '项目工作区不可用。'))
    return context.value
  }
  async function bundle() {
    const input = requireContext()
    if (!input) return
    try {
      const r = await getDesktopApi().diagnostics.exportDiagnosticBundle(input)
      if (r.exported)
        showToast({
          severity: 'success',
          summary: label('Diagnostic bundle saved', '诊断包已保存'),
          detail: r.path,
          life: 6000,
        })
      else if (!r.cancelled)
        options.report(r.reason ?? label('Export failed', '导出失败'))
    } catch (e) {
      options.report(e)
    }
  }
  async function jump({ action, step, facts }: DiagnosticJump) {
    const target = action.ui_target ?? action.id
    if (isWorkspaceRepairAction(action.id)) {
      if (requireContext())
        repair.value =
          action.id === 'rerun_step'
            ? {
                ...action,
                params: { step: action.rerun_from_step ?? step, ...action.params },
              }
            : action
    } else if (target === 'agent') ask()
    else if (action.id === 'create_new_workspace') options.createWorkspace()
    else if (target === 'resource_manager') options.resources()
    else if (action.id === 'run_doctor') options.doctor()
    else if (
      target === 'chip_viewer.macro_placement' ||
      action.id === 'open_macro_editor'
    )
      options.macros()
    else if (target === 'step_config') {
      const key = action.params?.config_key ?? facts?.config_key
      configKey.value = typeof key === 'string' ? key : undefined
      options.params(step)
    } else if (target === 'chip_viewer.coords') {
      const workspacePath = options.workspace.value
      if (!step || !workspacePath || !(await options.layout(step))) {
        if (workspacePath === options.workspace.value) options.analysis(step)
        return
      }
      if (workspacePath !== options.workspace.value) return
      const { x, y } = { ...facts, ...action.params }
      if (
        typeof x === 'number' &&
        Number.isFinite(x) &&
        typeof y === 'number' &&
        Number.isFinite(y)
      ) {
        try {
          await getDesktopApi().chipViewer.focusTarget({
            workspacePath,
            step,
            kind: 'bbox',
            bbox: [x, y, x, y],
          })
        } catch {
          options.analysis(step)
        }
      }
    } else if (target === 'source_editor' || target === 'location') {
      const { file, line } = { ...facts, ...action.params }
      if (typeof file === 'string' && typeof line === 'number')
        options.source({ file, line })
      else options.design()
    } else options.design()
  }
  return { context, repair, configKey, ask, bundle, jump }
}
