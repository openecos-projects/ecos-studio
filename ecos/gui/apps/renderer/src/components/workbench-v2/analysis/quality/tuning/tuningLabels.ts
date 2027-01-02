import { qualityLabel } from '../qualityLabels'
import type { Comparison, TuningProps } from './tuningModel'

type Copy = readonly [string, string]

const messages: Record<string, Copy> = {
  edit_parameters: ['Edit in Parameters', '前往参数页修改'],
  field_compare: ['baseline workspace ID', '基线工作区 ID'],
  field_overrides: ['parameter keys and values', '参数名与候选值'],
  field_objectives: ['objectives', '目标'],
  field_constraints: ['constraints', '约束'],
  field_metric: ['metric', '指标'],
  field_operator: ['operator', '比较关系'],
  field_value: ['value', '数值'],
  field_unit: ['unit', '计量单位'],
  field_expectedRevision: ['workspace revision', '工作区版本'],
  field_historyLimit: ['history limit', '历史采样上限'],
  field_request: ['request', '分析请求'],
  current: ['Current', '当前'],
  verified: ['Comparable', '同条件可比'],
  observational: ['Trend only', '仅可观察趋势'],
  incompatible: ['Different conditions', '条件不同'],
  insufficient: ['Incomplete evidence', '依据不足'],
  same_settings: ['Same settings', '相同配置'],
  project: ['Same project', '同项目'],
  host_unknown: ['Host not recorded', '未记录主机信息'],
  host_changed: ['Host or CPU count changed', '主机或 CPU 数量变化'],
  settings_changed: ['Different settings', '参数配置不同'],
  concurrency_unknown: ['Shared resource contention unknown', '无法确认并发资源占用'],
  attempt_mismatch: ['Resource sample from another attempt', '资源采样与运行批次不符'],
  parent_input_verified: [
    'Verified parent inputs, resource reference only',
    '父工作区输入已核验，仅供资源参考',
  ],
  reused_generation: ['Reused step counted once', '复用的步骤仅计一次'],
  legacy_runtime: ['Elapsed time from flow record', '耗时来自流程记录'],
  single_observation: ['Single observation', '仅一次测量'],
  rss_unavailable: ['No reliable peak RSS', '缺少可信的峰值 RSS'],
  sampled_process_rss: ['Sampled process-tree RSS', '进程树 RSS 采样'],
  none: ['No reference', '暂无参考'],
  minimize: ['Minimize', '越低越好'],
  maximize: ['Maximize', '越高越好'],
  observe: ['Observe', '只观察'],
  candidate: ['Comparable candidate', '可比候选'],
  screen: ['Intermediate trial', '阶段实验'],
  observation: ['Observation', '观察记录'],
  excluded: ['Excluded', '已排除'],
  improved: ['Improved', '改善'],
  regressed: ['Regressed', '回退'],
  unchanged: ['Unchanged', '无变化'],
  unknown: ['Unknown', '未知'],
  collect_measurements: ['Collect measurements before comparing.', '先补齐实测数据。'],
  select_objectives: [
    'Choose objectives to identify trade-offs.',
    '选择目标后，可查看各组的 Pareto 前沿。',
  ],
  compare_history: [
    'Compare with a previous workspace.',
    '选择同一项目的历史工作区对照。',
  ],
  run_control: ['Establish a control with the same inputs.', '用相同输入建立对照。'],
  inspect_constraints: [
    'Review the constraints and missing measurements.',
    '核查约束与缺失的测量。',
  ],
  verify_one_change: ['Check one change at a time.', '每次只变更一个参数，独立验证。'],
  replay_observation: [
    'Recheck the observation under comparable conditions.',
    '在相同条件下复核历史现象。',
  ],
  review_tradeoffs: [
    'Review gains and regressions together.',
    '对照收益与回退项，再选择候选。',
  ],
  review_provenance: [
    'Verify that inputs and tools match.',
    '核对输入、工艺与工具版本。',
  ],
  no_improvement: ['No improvement established.', '现有证据尚未表明改善。'],
  verify_inputs: ['Verify inputs', '核对输入'],
  verify_builds: ['Verify tool builds', '核对工具构建'],
  repeat_baseline: ['Repeat baseline', '复验基线'],
  isolate_parameter: ['Change one parameter', '仅变更单个参数'],
  remeasure_objectives: ['Remeasure objectives', '重新测量目标'],
  recheck_constraints: ['Check constraints', '复核约束'],
  full_flow_signoff: ['Review full-flow QoR', '复核全流程 QoR'],
  no_objectives: ['No objectives set', '未设目标'],
  measurement_missing: ['Missing measurement', '缺失实测值'],
  constraint_failed: ['Constraint violated', '不满足约束'],
  execution_unavailable: ['Execution not verified', '无法确认执行结果'],
  gate_blocked: ['Gate blocked', '门禁阻断'],
  evidence_incomplete: ['Incomplete evidence', '证据不完整'],
  fingerprint_version: ['Different fingerprint versions', '指纹版本不同'],
  generation_missing: ['Missing generation record', '代次记录缺失'],
  evidence_conflict: ['Conflicting evidence', '证据冲突'],
  eligibility_excluded: ['Ineligible candidate', '不符合候选条件'],
  delivery_blocked: ['Delivery blocked', '交付受阻'],
  metric_context_changed: ['Measurement context changed', '测量条件已变化'],
  emir_synthetic: ['Synthetic EMIR model', 'EMIR 使用合成模型'],
  emir_unqualified: ['Unqualified EMIR evidence', 'EMIR 依据未经确认'],
  activity_unverified: ['Switching activity unverified', '翻转活动未核验'],
  parameter_evidence_incomplete: ['Incomplete parameter evidence', '参数证据不完整'],
  delivery_pending: ['Delivery checks pending', '待确认交付'],
  no_comparable_peer: ['No comparable peer', '无可比样本'],
  unverified_provenance: ['Unverified source', '来源未核验'],
  repeated_measurement: ['Repeated measurement', '重复测量'],
  resolved: ['Resolved', '已解析'],
  overridden: ['Overridden', '已覆盖'],
  adjusted: ['Adjusted in config', '生成配置已调整'],
  drift: ['Drift', '值已变化'],
  conflict: ['Conflict', '存在冲突'],
  not_run: ['Not run', '尚未运行'],
  default: ['Default', '默认值'],
  workspace: ['Workspace', '工作区'],
  cli: ['CLI override', '命令行覆盖'],
  unrecognized_record: ['Unrecognized record', '记录无法识别'],
  divergent_steps: ['Different step values', '不同步骤的记录不一致'],
  divergent_config: ['Different generated configurations', '生成配置存在差异'],
  incomplete_record: ['Incomplete record', '参数记录不完整'],
  incomplete_step: ['Incomplete step', '步骤未完成'],
  generation_mismatch: ['Step generation mismatch', '步骤代次不符'],
  legacy_generation: ['Legacy generation metadata', '旧版代次信息'],
  mismatched_record: ['Record does not match the step', '参数记录与步骤不符'],
  missing_record: ['Missing parameter record', '缺参数记录'],
  invalid_record: ['Invalid parameter record', '参数记录无效'],
  invalid_value: ['Invalid recorded value', '记录值无效'],
  unverified_config: ['Configuration unverified', '配置未核验'],
  missing_config: ['Missing generated configuration', '生成配置缺失'],
  invalid_config: ['Invalid generated configuration', '生成配置无效'],
  snapshot_changed: ['Snapshot changed', '快照已变化'],
  modified_config: ['Configuration modified', '配置已变更'],
  journal_mismatch: ['Parameter journal mismatch', '参数变更记录不符'],
  baseline_mismatch: ['Baseline mismatch', '基线不一致'],
  resolved_changed: ['Resolved value changed', '解析值发生变化'],
  malformed_override: ['Enter a key and a value.', '填写参数名和值。'],
  unknown_parameter: ['Unknown parameter.', '目录未收录此参数。'],
  parameter_not_applicable: ['Not applicable here.', '此参数不适用于当前工作区。'],
  parameter_step_required: ['Specify a step.', '请指定参数所属步骤。'],
  parameter_requires_refresh: ['Refresh the parameter catalog.', '请重新读取参数目录。'],
  conflicting_config_target: [
    'Use one value per configuration field in a step.',
    '同一步骤的多个参数会写入同一配置字段，请统一取值或只提交一项。',
  ],
  conflicting_parameter_patch: ['Conflicting changes.', '修改之间存在冲突。'],
  invalid_parameter: ['Invalid type or range.', '类型或取值范围不正确。'],
  invalid_scope: ['Invalid scope.', '作用域无效。'],
  invalid_frequency: ['Invalid frequency.', '频率无效。'],
  invalid_placement: ['Check placement constraints.', '请核查布局约束。'],
  unavailable_profile: ['Profile unavailable.', '该配置方案不可用。'],
  missing_parameters: ['Missing parameter data.', '缺少参数记录。'],
  invalid_flow: ['Flow definition unavailable.', '流程定义不可用。'],
  conflicting_evidence: ['Evidence conflicts.', '来源证据冲突。'],
  unsupported_value: ['Unsupported value.', '不支持该值。'],
  unsupported_native_parameter: [
    'The inspected native tool does not support this parameter.',
    '已核对的原生工具版本不支持此参数。',
  ],
  native_supported: ['Supported in source', '源码支持'],
  native_unsupported: ['Unsupported in source', '源码不支持'],
  native_unknown: ['Native support unknown', '原生支持未核实'],
  consumption_unknown: ['Use unverified', '尚未核实'],
  consumption_observed: ['Use observed', '已确认使用'],
  consumption_not_consumed: ['Not used', '未使用'],
}

const axes: Record<string, Copy> = {
  design: ['Design', '设计'],
  inputs: ['Inputs', '设计输入'],
  constraints: ['Constraints', '约束'],
  pdk: ['PDK', '工艺包'],
  models: ['Models', '模型库'],
  corners: ['Corners', '工艺角'],
  flow: ['Flow', '流程'],
  tools: ['Tool builds and execution budget', '工具构建与运行预算'],
  metrics: ['Metrics', '指标口径'],
  activity: ['Activity', '翻转活动'],
  seed: ['Seed', '随机种子'],
}

const ppaNames: Record<string, Copy> = {
  sta_setup_wns: ['Setup slack', '建立时间最差裕量'],
  sta_hold_wns: ['Hold slack', '保持时间最差裕量'],
  power_analysis_computed_total_uw: ['Total power', '总功耗'],
  die_area: ['Die area', '芯片面积'],
}
const metricNames: Record<string, Copy> = {
  ...ppaNames,
  sta_setup_tns: ['Setup TNS', '建立时间总负裕量'],
  sta_hold_tns: ['Hold TNS', '保持时间总负裕量'],
  sta_setup_violation_count: ['Setup violations', '建立时间违例'],
  sta_hold_violation_count: ['Hold violations', '保持时间违例'],
  sta_frequency_mhz: ['STA frequency', 'STA 频率'],
  sta_target_frequency_mhz: ['Target frequency', '目标频率'],
  core_area: ['Core area', '核心面积'],
  active_std_cell_area: ['Pre-filler cell area', '填充前标准单元面积'],
  active_std_cell_count: ['Pre-filler cells', '填充前标准单元数'],
  placeopt_added_instances: ['PlaceOpt added instances', 'PlaceOpt 新增实例数'],
  placeopt_removed_instances: ['PlaceOpt removed instances', 'PlaceOpt 移除实例数'],
  placeopt_changed_masters: ['PlaceOpt cell replacements', 'PlaceOpt 更换单元类型数'],
  placeopt_setup_wns_ns: ['PlaceOpt setup WNS', 'PlaceOpt 建立时间 WNS'],
  placeopt_setup_tns_ns: ['PlaceOpt setup TNS', 'PlaceOpt 建立时间 TNS'],
  placeopt_hold_wns_ns: ['PlaceOpt hold WNS', 'PlaceOpt 保持时间 WNS'],
  placeopt_hold_tns_ns: ['PlaceOpt hold TNS', 'PlaceOpt 保持时间 TNS'],
  placeopt_pre_dr_setup_wns_ns: [
    'PlaceOpt pre-DR setup WNS',
    'PlaceOpt 详布前建立时间 WNS',
  ],
  placeopt_pre_dr_setup_tns_ns: [
    'PlaceOpt pre-DR setup TNS',
    'PlaceOpt 详布前建立时间 TNS',
  ],
  placeopt_pre_dr_hold_wns_ns: [
    'PlaceOpt pre-DR hold WNS',
    'PlaceOpt 详布前保持时间 WNS',
  ],
  placeopt_pre_dr_hold_tns_ns: [
    'PlaceOpt pre-DR hold TNS',
    'PlaceOpt 详布前保持时间 TNS',
  ],
  placeopt_gr_overflow: ['PlaceOpt GR overflow', 'PlaceOpt 全局布线溢出量'],
  placement_added_instances: ['Placement added instances', '布局新增实例数'],
  placement_removed_instances: ['Placement removed instances', '布局移除实例数'],
  placement_changed_masters: ['Placement cell replacements', '布局更换单元类型数'],
  placement_matched_instances: ['Placement matched instances', '布局匹配实例数'],
  placement_displacement_p95_um: ['Placement P95 displacement', '布局 P95 位移'],
  placement_displacement_max_um: ['Placement max displacement', '布局最大位移'],
  cts_added_instances: ['CTS added instances', 'CTS 新增实例数'],
  cts_removed_instances: ['CTS removed instances', 'CTS 移除实例数'],
  cts_changed_masters: ['CTS cell replacements', 'CTS 更换单元类型数'],
  cts_matched_instances: ['CTS matched instances', 'CTS 匹配实例数'],
  cts_displacement_p95_um: ['CTS P95 displacement', 'CTS P95 位移'],
  cts_displacement_max_um: ['CTS max displacement', 'CTS 最大位移'],
  routing_added_instances: ['Routing added instances', '布线新增实例数'],
  routing_removed_instances: ['Routing removed instances', '布线移除实例数'],
  routing_changed_masters: ['Routing cell replacements', '布线更换单元类型数'],
  routing_matched_instances: ['Routing matched instances', '布线匹配实例数'],
  routing_displacement_p95_um: ['Routing P95 displacement', '布线 P95 位移'],
  routing_displacement_max_um: ['Routing max displacement', '布线最大位移'],
  sizer_added_instances: ['Sizer added instances', 'Sizer 新增实例数'],
  sizer_removed_instances: ['Sizer removed instances', 'Sizer 移除实例数'],
  sizer_changed_masters: ['Sizer cell replacements', 'Sizer 更换单元类型数'],
  core_utilization: ['Core Utilization', '核心利用率'],
  power_analysis_dynamic_uw: ['Dynamic power', '动态功耗'],
  power_analysis_leakage_uw: ['Leakage', '漏电功耗'],
  route_wirelength: ['Routed wirelength', '布线总长'],
  drc_count: ['DRC violations', 'DRC 违例'],
  lvs_count: ['LVS violations', 'LVS 违例'],
  synthesis_cell_area: ['Synthesis cell area', '综合单元面积'],
  synthesis_cell_count: ['Synthesized cells', '综合单元数'],
  synthesis_wire_count: ['Synthesis wires', '综合连线数'],
  synthesis_power_dynamic_uw: ['Synthesis dynamic power', '综合动态功耗'],
  synthesis_power_leakage_uw: ['Synthesis leakage', '综合漏电功耗'],
  place_hpwl: ['Placement HPWL', '布局 HPWL'],
  place_grwl: ['Placement GRWL', '布局 GRWL'],
  place_flute_wirelength: ['Placement FLUTE length', '布局 FLUTE 估计线长'],
  place_congestion_egr_overflow_max: ['Peak EGR overflow', 'EGR 最大溢出'],
  place_congestion_egr_overflow_total: ['Total EGR overflow', 'EGR 总溢出'],
  place_rudy_utilization_max: ['Peak RUDY utilization', 'RUDY 最大利用率'],
  place_lutrudy_utilization_max: ['Peak LUTRUDY utilization', 'LUTRUDY 最大利用率'],
  cts_buffer_count: ['CTS buffers', 'CTS 缓冲器数'],
  cts_inverter_count: ['CTS inverters', 'CTS 反相器数'],
  clock_path_max_buffer: ['Max clock-path buffers', '时钟路径最大缓冲器数'],
  clock_path_min_buffer: ['Min clock-path buffers', '时钟路径最少缓冲器数'],
  clock_wirelength: ['Clock wirelength', '时钟线长'],
  cts_worst_optimized_skew_ns: ['Worst optimized skew', '优化后最差偏斜'],
  route_la_total_overflow: ['Layer assignment overflow', '布线层分配总溢出'],
  route_dr_total_violation_count: ['Detailed routing violations', '详细布线违例'],
  route_via_count: ['Vias', '通孔数'],
  rcx_spef_file_count: ['SPEF files', 'SPEF 文件数'],
  rcx_expected_corner_count: ['Expected RCX corners', '预期 RCX 工艺角数'],
  rcx_missing_corner_count: ['Missing RCX corners', '缺失 RCX 工艺角数'],
  rcx_spef_parse_failure_count: ['SPEF parse failures', 'SPEF 解析失败数'],
  rcx_worst_total_capacitance_ff: ['Worst total capacitance', '最差总电容'],
  rcx_worst_coupling_capacitance_ff: ['Worst coupling capacitance', '最差耦合电容'],
  emir_ir_drop_ratio: ['IR drop ratio', 'IR 压降比例'],
  emir_em_violation_count: ['EM violations', 'EM 违例'],
  antenna_violation_count: ['Antenna violations', '天线违例'],
  antenna_signal_net_count: ['Antenna signal nets', '天线检查信号网数'],
  antenna_gate_pin_count: ['Antenna gate pins', '天线检查栅极引脚数'],
  harden_artifact_missing_count: ['Missing harden artifacts', '固化制品缺失数'],
  sta_max_transition_violation_count: ['Transition violations', '转换时间违例'],
  sta_max_capacitance_violation_count: ['Capacitance violations', '电容违例'],
  sta_max_fanout_violation_count: ['Fanout violations', '扇出违例'],
  sta_corner_count: ['STA corners', 'STA 工艺角数'],
  sta_expected_corner_count: ['Expected STA corners', '预期 STA 工艺角数'],
  sta_missing_corner_count: ['Missing STA corners', '缺失 STA 工艺角数'],
}

/** Presentation only. Pin the user's goals and constraints above other reported metrics. */
export function displayMetrics<T extends { metric: string }>(
  comparison: Comparison,
  rows: T[],
) {
  const keys = new Set([
    ...comparison.objectives,
    ...comparison.constraints.map((c) => c.metric),
    ...Object.keys(ppaNames),
  ])
  const order = new Map([...keys].map((key, i) => [key, i]))
  const rank = (row: T) => order.get(row.metric) ?? order.size
  return [...rows].sort((a, b) => rank(a) - rank(b))
}

export function useTuningLabels(props: Pick<TuningProps, 'locale'>) {
  const t = (en: string, zh: string) => (props.locale === 'zh' ? zh : en)
  const read = (dictionary: Record<string, Copy>, key: string) =>
    Object.hasOwn(dictionary, key) ? t(...dictionary[key]) : undefined

  function term(code: string) {
    const text = read(messages, code)
    if (text) return text
    const match = /^(\w+)_(changed|missing|incomplete)$/.exec(code)
    const axis = match && read(axes, match[1])
    if (axis && match) {
      if (match[2] === 'changed') return t(axis + ' differ', axis + '发生变化')
      if (match[2] === 'missing') return t('Missing ' + axis, '缺少' + axis)
      return t('Incomplete ' + axis, axis + '信息不完整')
    }
    return qualityLabel(props.locale, code)
  }

  function value(input: unknown) {
    if (input === undefined) return '—'
    if (input === null) return t('Unset', '未设置')
    if (input === '') return '""'
    if (Array.isArray(input)) return JSON.stringify(input)
    if (Object.is(input, -0)) return '−0'
    return String(input)
  }

  const metric = (key: string) => read(metricNames, key) ?? key
  return { t, term, metric, value }
}
