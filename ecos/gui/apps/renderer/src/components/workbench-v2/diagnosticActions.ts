import type {
  RemediationAction,
  WorkspaceCheckItem,
  DiagnosticRecord,
} from '@ecos-studio/shared'
import type { FailureDiagnosis } from './failureDiagnosis'
import { extractActionParameters, stepShortLabel } from './diagnosticCopy'

export interface DiagnosticJump {
  action: RemediationAction
  step?: string
  facts?: Record<string, unknown>
}
function readinessFallback(code: string, category: string) {
  if (code === 'step.upstream_artifact_missing') return 'rerun_step'
  if (code === 'workspace.snapshot_drifted') return 'refresh_workspace'
  if (category === 'tools' || category === 'pdk') return 'resource_manager'
  return category === 'config' ? 'step_config' : 'open_config'
}
export function readinessJumps(
  item: WorkspaceCheckItem,
  diagnostics: DiagnosticRecord[],
): DiagnosticJump[] {
  const matches = diagnostics.filter(
    (d) =>
      (d.code === item.id || d.id === item.id) &&
      (!item.step || !d.cause_step || d.cause_step === item.step),
  )
  const d = matches.find((d) => d.summary === item.summary) ?? matches[0]
  const code = d?.code ?? item.id
  const fallback = readinessFallback(code, item.category)
  return (
    d?.actions?.length
      ? d.actions
      : [{ id: fallback, tier: 'guided' as const, label_key: '', label_fallback: '' }]
  ).map((action) => {
    const step =
      action.rerun_from_step ?? d?.recovery_start_step ?? d?.cause_step ?? item.step
    let resolved: RemediationAction = action
    if (action.id === 'check_config' && !action.ui_target)
      resolved = { ...action, id: fallback }
    if (resolved.id === 'rerun_producer' || resolved.id === 'rerun_step') {
      resolved = { ...resolved, id: 'rerun_step', params: { step, ...action.params } }
    }
    return { step, facts: d?.facts, action: resolved }
  })
}
type Label = (en: string, zh: string) => string
export function jumpLabel({ action, step }: DiagnosticJump, label: Label) {
  if (action.id === 'rerun_step') {
    const enStep = step ?? ''
    const zhStep = step ? stepShortLabel(step) : ''
    return label(`Rerun ${enStep}`.trim(), `重跑 ${zhStep}`.trim())
  }
  if (action.id === 'refresh_workspace')
    return label('Refresh Snapshot & Rerun…', '刷新快照并重跑…')
  if (action.id === 'set_param') {
    const params = extractActionParameters(action)
    const entries = Object.entries(params)
    if (entries.length === 1) {
      const [key, value] = entries[0]!
      if (key === 'floorplan.core_util')
        return label(`Set core_util = ${value} & Rerun`, `调整利用率至 ${value} 并重跑`)
      return label(`Set ${key} = ${value} & Rerun`, `修改 ${key} = ${value} 并重跑`)
    }
    return label('Edit Parameter & Rerun', '调整参数并重跑')
  }
  if (action.id === 'fork_candidate') {
    const params = extractActionParameters(action)
    if ('floorplan.core_util' in params) {
      const util = params['floorplan.core_util']
      return label(`Fix: core_util = ${util} & Rerun`, `一键降利用率至 ${util} 并重跑`)
    }
    return label('Fix & Rerun in Candidate', '一键修复并派生重跑')
  }
  if (action.id === 'fix_project_doctor' || action.id === 'reconcile_project')
    return label('Preview project repair', '预览项目修复')
  switch (action.id) {
    case 'set_design_top':
      return label('Set Design Top Module', '设置设计顶层模块')
    case 'add_rtl':
      return label('Add Missing RTL Source', '添加缺失的 RTL 源文件')
    case 'open_source':
      return label('Open RTL Source', '打开 RTL 源文件')
    case 'edit_timing_constraints':
      return label('Edit Timing Constraints', '编辑时序约束')
    case 'inspect_inputs':
      return label('Inspect Design Inputs', '检查设计输入')
    case 'inspect_checklist':
      return label('Inspect Checklist', '查看检查清单')
    case 'reduce_parallelism':
      return label('Reduce Parallelism', '降低并行度')
    case 'resume':
      return label('Resume Flow', '继续运行流程')
  }
  switch (action.ui_target ?? action.id) {
    case 'open_config':
      return label('Design Configuration', '设计配置')
    case 'create_new_workspace':
      return label('Create workspace', '创建工作区')
    case 'step_config':
      return label('Step parameters', '步骤参数')
    case 'chip_viewer.macro_placement':
    case 'open_macro_editor':
      return label('Place macros in Chip Viewer', '在 Chip Viewer 中摆放宏单元')
    case 'chip_viewer.coords':
      return label('Open layout', '打开版图')
    case 'resource_manager':
      return label('Resource Manager', '资源管理器')
    case 'run_doctor':
      return label('Check environment', '检查环境')
    case 'source_editor':
    case 'location':
      return label('Open source', '打开源文件')
    case 'agent':
      return label('Ask Copilot', '交给 Copilot 排查')
  }
  return action.label_fallback || label('Design configuration', '设计配置')
}
export function diagnosticPrompt(d: FailureDiagnosis, label: Label) {
  return [
    label(
      'Investigate this flow failure and suggest the next step.',
      '请排查此流程故障并建议下一步操作。',
    ),
    JSON.stringify(
      {
        code: d.code ?? null,
        causeStep: d.causeStep ?? d.step,
        substage: d.substage ?? null,
        summary: d.summary,
        facts: d.facts ?? {},
        excerpt: d.excerpt.slice(-12),
        recoveryStartStep: d.recoveryStartStep ?? null,
      },
      null,
      2,
    ),
  ].join('\n')
}
