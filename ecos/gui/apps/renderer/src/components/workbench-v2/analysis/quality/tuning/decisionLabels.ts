import type { Decision, TuningProps } from './tuningModel'
import { useTuningLabels } from './tuningLabels'

type Copy = readonly [string, string]
type Reference = Decision['references'][number]
const actions: Record<Decision['action'], Copy> = {
  resolve_blockers: ['Resolve the recorded blockers first', '先解决已记录的阻断项'],
  review_evidence: ['Check the measurement evidence', '先核实测量依据'],
  select_objectives: ['Choose an optimization goal', '先选择优化目标'],
  review_constraints: ['Review the constraints', '核对目标约束'],
  verify_project: ['Verify one change from this project', '复验项目中的单参数改动'],
  replay_project: ['Recheck a project observation', '复核项目中的历史观察'],
  inspect_benchmark: ['Inspect a benchmark setting', '查看 Benchmark 先验值'],
  inspect_reference: ['Check the available references', '核对已有参考值'],
  run_control: ['Establish a comparable baseline', '建立可比的实测基线'],
  review_tradeoffs: ['Review the measured trade-offs', '权衡实测收益与回退'],
  no_improvement: ['No improvement demonstrated', '暂未发现有证据支持的改善'],
}
const sources: Record<Reference['source'], Copy> = {
  project: ['Project measurements', '项目实测'],
  benchmark: ['Benchmark prior', 'Benchmark 先验'],
  qor: ['QoR guidance', 'QoR 提示'],
  default: ['Parameter default', '参数默认值'],
}
const dispositions: Record<Reference['disposition'], Copy> = {
  supports: ['Supports', '支持主建议'],
  deferred: ['Deferred', '暂不采用'],
  conflict: ['Conflict', '证据冲突'],
  reference: ['Reference only', '仅供参考'],
}
const reasons: Record<string, Copy> = {
  benchmark_reference: [
    'Historical benchmark setting for reference.',
    'Benchmark 的历史取值仅供参考。',
  ],
  unsupported_native_parameter: [
    'The native tool does not support this parameter in the inspected version.',
    '已核对的原生工具版本不支持此参数。',
  ],
  gate_blocked: ['A recorded QoR gate is blocking progress.', '已有 QoR 门禁阻断。'],
  delivery_blocked: ['Delivery checks are blocked.', '现有交付检查未通过。'],
  execution_unavailable: ['Execution could not be verified.', '无法核实运行结果。'],
  evidence_conflict: ['The available evidence conflicts.', '现有证据相互矛盾。'],
  evidence_incomplete: ['Measurement evidence is incomplete.', '测量依据不完整。'],
  parameter_drift: [
    'Recorded and current settings differ.',
    '记录的参数与当前设置不一致。',
  ],
  parameters_incomplete: ['Parameter provenance is incomplete.', '参数来源记录不完整。'],
  objective_missing: [
    'Choose a metric and update the analysis to compare trials.',
    '选择目标指标并更新分析后，才能对照试验结果。',
  ],
  measurement_missing: [
    'A required measurement is missing.',
    '缺少目标或约束所需的实测值。',
  ],
  constraint_failed: ['A required bound was not met.', '未满足指定约束。'],
  project_verified: [
    'The project has a comparable one-parameter trial.',
    '本项目有同条件可比的单参数试验。',
  ],
  project_observation: [
    'The project shows a trend. The measurement conditions still need verification.',
    '项目历史显示出趋势，测量条件仍需复核。',
  ],
  project_counterevidence: [
    'Project measurements contradict the proposed change.',
    '项目实测中存在反例。',
  ],
  project_alternatives: [
    'Other project settings also warrant comparison.',
    '本项目还有其他可对照的设置。',
  ],
  no_comparable_peer: ['There is no comparable workspace.', '暂无可比工作区。'],
  benchmark_matched: [
    'The benchmark matches the available conditions.',
    'Benchmark 与已知条件匹配。',
  ],
  benchmark_incompatible: [
    'The benchmark used different conditions.',
    'Benchmark 条件与本项目不同。',
  ],
  benchmark_budget_unverified: [
    'The benchmark thread count or parallel step limit could not be verified.',
    '无法核实基准实验的线程数或步骤并发上限。',
  ],
  benchmark_unverified: [
    'The benchmark source or conditions are unverified.',
    'Benchmark 来源或条件尚未核实。',
  ],
  benchmark_constraints_unknown: [
    'The benchmark does not establish whether these constraints are met.',
    'Benchmark 无法证明当前约束可满足。',
  ],
  benchmark_conflict: ['Benchmark evidence conflicts.', 'Benchmark 证据存在冲突。'],
  qor_reference: [
    'QoR provides a diagnostic clue for this parameter.',
    'QoR 为此参数提供诊断线索。',
  ],
  qor_stale: ['The QoR guidance is out of date.', 'QoR 提示已过期。'],
  qor_unverified: ['The QoR guidance has not been verified.', 'QoR 提示尚未核实。'],
  qor_coupled_parameters: [
    'ECC kept a multi-parameter QoR recipe together and excluded it from single-parameter suggestions.',
    'QoR 中有一组需要联动调整的参数，已从单参数建议中排除。',
  ],
  default_reference: [
    'The default is a configuration reference.',
    '默认值仅用于核对配置。',
  ],
  preview_unavailable: [
    'No safe parameter preview is available.',
    '当前无法预览这一改动。',
  ],
  invalid_candidate: [
    'The proposed value is invalid for this parameter.',
    '该候选值不适用于此参数。',
  ],
  no_improvement: [
    'Measurements do not establish an improvement.',
    '现有实测尚不能证明改善。',
  ],
  competing_values: [
    'Evidence points to different values.',
    '不同证据支持的取值不一致。',
  ],
  same_value: ['The setting already has this value.', '当前已采用该值。'],
  agrees_with_selection: [
    'This value matches the proposed change.',
    '与主建议取值一致。',
  ],
  project_preferred: [
    'ECC gave priority to project measurements.',
    'ECC 优先采用项目实测依据。',
  ],
  benchmark_preferred: [
    'ECC gave priority to the matching benchmark.',
    'ECC 优先参考条件匹配的 Benchmark。',
  ],
  lower_priority: ['Another source took precedence.', '有优先级更高的依据。'],
  review_tradeoffs: ['Goals have conflicting outcomes.', '不同目标存在取舍。'],
}

export function useDecisionLabels(props: Pick<TuningProps, 'locale'>) {
  const { t } = useTuningLabels(props)
  return {
    action: (key: Decision['action']) => t(...actions[key]),
    source: (key: Reference['source']) => t(...sources[key]),
    disposition: (key: Reference['disposition']) => t(...dispositions[key]),
    reason: (key: string) => (Object.hasOwn(reasons, key) ? t(...reasons[key]) : key),
  }
}
