import { formatLocale } from '@/i18n/messages'
import type { AnalysisTone } from '../analysisTypes'

export type QualityLocale = 'en' | 'zh'
type Label = readonly [string, string]
const labels: Record<string, Label> = {
  execution: ['Execution', '请求执行'],
  gate: ['Quality gates', '质量门禁'],
  evidence: ['Evidence', '证据'],
  delivery: ['Delivery', '交付'],
  eligibility: ['Eligibility', '候选资格'],
  completed: ['Completed', '已完成'],
  gate_blocked: ['Stopped by gate', '门禁拦截'],
  failed: ['Failed', '执行失败'],
  resource_stopped: ['Resource limit', '资源受限'],
  cancelled: ['Cancelled', '已取消'],
  partial: ['Partial', '部分完成'],
  running: ['Running', '运行中'],
  not_started: ['Not started', '未开始'],
  unknown: ['Unverified', '待核实'],
  blocked: ['Blocked', '阻断'],
  warning: ['Warning', '告警'],
  passed: ['Passed', '通过'],
  complete: ['Complete', '完整'],
  conflict: ['Conflicting', '有冲突'],
  not_requested: ['Not requested', '未请求'],
  pending: ['Pending', '待检查'],
  ready: ['Ready', '已就绪'],
  exported: ['Exported', '已导出'],
  candidate: ['Candidate', '候选'],
  review: ['Review', '待复核'],
  excluded: ['Excluded', '已排除'],
  blocker: ['Blocker', '阻断'],
  verified: ['Verified', '已验证'],
  observational: ['Observation only', '仅供观察'],
  incompatible: ['Incompatible', '不可比'],
  insufficient: ['Insufficient evidence', '证据不足'],
  available: ['Available', '可用'],
  missing: ['Missing', '缺失'],
  invalid: ['Invalid', '无效'],
  stale: ['Stale', '已过期'],
  not_run: ['Not run', '未运行'],
  summary: ['Summary only', '仅有汇总'],
  preview: ['Preview only', '仅有预览'],
  input: ['Input', '输入路径'],
  output: ['Output', '输出路径'],
  internal: ['Internal', '内部路径'],
  io: ['I/O', '输入输出'],
  measured_utilization_pct: ['Measured utilization', '实测利用率'],
  sta_setup_wns: ['Setup worst slack', '建立时间最差裕量'],
  sta_hold_wns: ['Hold worst slack', '保持时间最差裕量'],
  sta_max_transition_violation_count: ['Transition violations', '转换时间违例'],
  sta_max_capacitance_violation_count: ['Capacitance violations', '电容违例'],
  sta_max_fanout_violation_count: ['Fanout violations', '扇出违例'],
  quality_gate: ['Quality check', '质量检查'],
  artifact_missing: ['Missing artifact', '缺少结果文件'],
  flow_failure: ['Flow error', '运行错误'],
  evidence_conflict: ['Inconsistent evidence', '证据冲突'],
  evidence_missing: ['Missing evidence', '缺少证据'],
  advisory: ['Advisory', '风险提示'],
  interrupted: ['Interrupted', '运行中断'],
  scope_incomplete: ['Incomplete request', '请求范围尚未完成'],
  upstream_blocked: ['Blocked by dependency', '受上游阻断'],
  parameter_drift: ['Parameter discrepancy', '参数来源不一致'],
  resource_stop: ['Resource stop', '资源限制导致中止'],
  review_setup_paths: [
    'Inspect setup paths at the worst corner',
    '检查最差工艺角的建立时间路径',
  ],
  review_hold_paths: [
    'Inspect hold paths at the worst corner',
    '检查最差工艺角的保持时间路径',
  ],
  inspect_io_constraints: [
    'Check I/O delays and the reference clock',
    '核对输入输出延时与参考时钟',
  ],
  inspect_drv: [
    'Review transition, capacitance and fanout violations',
    '检查转换时间、电容与扇出违例',
  ],
  inspect_geometry: [
    'Inspect the reported rules, layers and regions',
    '按规则、层和区域核查几何违例',
  ],
  trace_connectivity: [
    'Trace opens and shorts on the reported nets',
    '检查相关网络的开路和短路',
  ],
  check_equivalence: [
    'Check logic equivalence and mapped ports',
    '检查逻辑等价性与端口映射',
  ],
  review_power_model: [
    'Verify switching activity and power models',
    '核对翻转活动和功耗模型',
  ],
  review_antenna: ['Check antenna rules and pin coverage', '检查天线规则和引脚覆盖率'],
  review_inputs: ['Validate the design inputs and constraints', '核对设计输入和约束'],
  inspect_tool_failure: [
    'Review the first failing step and its diagnostics',
    '查看首个失败步骤及其诊断',
  ],
  inspect_resource_limits: [
    'Compare resource limits with measured runtime and memory',
    '对照历史耗时与峰值内存核查资源限制',
  ],
  verify_artifacts: [
    'Check required artifacts and their revisions',
    '核查要求的结果文件及其版本',
  ],
  verify_coverage: [
    'Check required evidence and missing measurements',
    '检查所需证据与缺失测量项',
  ],
  verify_parameters: [
    'Compare creation, current and recorded values',
    '对照创建值、当前值与步骤记录值',
  ],
  review_gate: ['Review the measured value and gate policy', '复核观测值与门禁策略'],
  verify_scope: ['Confirm which steps were requested', '核对本轮请求的步骤范围'],
  inspect_constraints: ['Check constraint values and units', '核对约束取值与单位'],
  verify_corners: ['Confirm coverage of configured corners', '核对配置的角是否都已分析'],
  inspect_sdc: ['Check effective SDC constraints', '核对实际生效的 SDC 约束'],
  inspect_input_delay: [
    'Check input delay and external launch clock',
    '核对输入延时与外部发射时钟',
  ],
  inspect_output_delay: [
    'Check output delay and capture clock',
    '核对输出延时与捕获时钟',
  ],
  inspect_clock_pair: [
    'Check the launch and capture clock relationship',
    '核对收发时钟的关系',
  ],
  inspect_recovery_removal: ['Inspect recovery and removal checks', '检查恢复与移除时间'],
  trace_cell_delay: [
    'Trace dominant cell delay to its instance',
    '定位延时占比最大的单元实例',
  ],
  inspect_net_delay: [
    'Check load and routing on the critical net',
    '检查关键网络的负载与布线',
  ],
  inspect_hold_tradeoff: [
    'Recheck both Setup and Hold margins after changes',
    '改参后同时复核 建立时间和保持时间裕量',
  ],
  inspect_drv_loads: [
    'Inspect DRV loads, fanout and transitions',
    '检查 DRV 负载、扇出和转换时间',
  ],
  verify_path_coverage: [
    'Check which paths and corners the preview covers',
    '确认路径预览覆盖的范围与角',
  ],

  // Workspace identity, scope and saved evidence
  snapshot_mismatch: [
    'Engineering snapshot does not match the current run',
    '工程快照与当前运行记录不符',
  ],
  run_mismatch: [
    'Run record is inconsistent with this workspace',
    '运行记录与当前工作区不符',
  ],
  plan_mismatch: [
    'Requested steps differ from the recorded run plan',
    '请求的步骤与运行计划不符',
  ],
  unknown_scope: [
    'The requested step range cannot be verified',
    '无法确认本次请求的步骤范围',
  ],
  generation_mismatch: [
    'Step outputs do not match the committed run',
    '步骤结果与已提交的运行记录不符',
  ],
  legacy_generation: [
    'Older records lack a verifiable run ID',
    '旧版记录缺少可核验的运行标识',
  ],
  stale_artifact: [
    'Result file predates the latest step request',
    '结果文件早于最近一次步骤请求',
  ],
  input_tree_unavailable: [
    'The design input files could not be listed',
    '无法完整列出设计输入文件',
  ],
  input_digest_unavailable: [
    'The design input digest could not be verified',
    '无法核验设计输入文件的摘要',
  ],
  invalid_comparison_context: [
    'Invalid comparison settings or input records',
    '对比条件或输入记录无效',
  ],
  checklist_missing: ['Missing signoff checklist', '缺少签核检查清单'],
  invalid_checklist: [
    'The signoff checklist contains invalid entries',
    '签核检查清单包含无效条目',
  ],
  checklist_conflict: [
    'Checklist entries and saved results disagree',
    '检查清单条目与已保存的结论不一致',
  ],
  gate_conflict: [
    'The gate result conflicts with other evidence or its policy',
    '门禁结论与其他证据或门禁策略冲突',
  ],
  gate_unavailable: [
    'No result is available for this gate',
    '当前门禁没有可用的检查结果',
  ],
  policy_missing: [
    'Cannot determine whether this gate blocks delivery',
    '缺少门禁策略，无法确定是否阻断',
  ],

  // Measurements and limits
  feature_unavailable: ['Step analysis data is unavailable', '无法读取步骤分析数据'],
  feature_version_unknown: [
    'Unrecognized step report format',
    '无法识别步骤报告的格式版本',
  ],
  metrics_missing: [
    'Measurements listed in the summary are missing',
    '缺少汇总中列出的实测指标',
  ],
  metric_unavailable: [
    'No measurement is available for this metric',
    '缺少该指标的实测值',
  ],
  metric_invalid: ['Invalid metric record, value or unit', '指标记录、数值或单位无效'],
  metric_conflict: [
    'Repeated measurements disagree on value or unit',
    '同一指标的数值或单位不一致',
  ],
  metric_count_conflict: [
    'The number of measurements differs from the summary',
    '实测指标数量与汇总不一致',
  ],
  metric_revision_conflict: [
    'Measurements and summary use different analysis revisions',
    '指标与汇总的分析版本不同',
  ],
  metric_source_conflict: [
    'Sources disagree on the same measurement',
    '不同来源的实测指标不一致',
  ],
  metric_source_mismatch: [
    'Cannot verify this metric against its source',
    '无法从原始记录核验该指标',
  ],
  count_unverified: ['The violation total could not be verified', '无法核验违例总数'],
  metric_limit: [
    'Only part of the metric list fits in the report',
    '指标数量超过报告上限，仅展示部分指标',
  ],
  stage_limit: [
    'Only part of the step history fits in the report',
    '步骤数量超过报告上限，仅展示部分步骤',
  ],

  // Timing and constraints
  sta_feature_stale: [
    'STA report does not match the completed step',
    'STA 报告与已完成的步骤不符',
  ],
  sta_schema_unsupported: ['Unsupported STA report version', '暂不支持此版本的 STA 报告'],
  sta_coverage_incomplete: [
    'Some STA corners lack valid results',
    '部分时序角缺少有效结果',
  ],
  sta_corner_conflict: [
    'Inconsistent timing results within a corner',
    '同一时序角内的检查结果相互矛盾',
  ],
  sta_metric_conflict: [
    'Corner results conflict with the timing summary or gate',
    '分角结果与时序汇总或门禁结论冲突',
  ],
  sta_path_unreadable: ['The timing path file could not be read', '无法读取时序路径文件'],
  sta_path_preview_incomplete: [
    'Some timing path samples are missing or unusable',
    '部分时序路径样例缺失或无效',
  ],
  sta_path_conflict: [
    'A path has negative slack but the corner reports zero violations',
    '路径余量为负，但对应时序角的违例数为零',
  ],
  sta_sdc_missing: ['No record of the SDC used for STA', '缺少 STA 实际使用的 SDC 记录'],
  sta_sdc_invalid: [
    'Invalid SDC digest, file size or target frequency',
    'SDC 摘要、文件大小或目标频率无效',
  ],
  sta_sdc_conflict: [
    'SDC evidence disagrees with the recorded timing constraints',
    'SDC 记录与时序指标中的约束不一致',
  ],

  // Layout, routing and power
  route_selection_unknown: [
    'Cannot identify the adopted routing iteration',
    '无法确认最终采用的布线轮次',
  ],
  clock_coverage_partial: [
    'Some CTS clock records are missing from the report',
    '报告仅包含部分 CTS 时钟记录',
  ],
  antenna_coverage_unknown: [
    'Antenna check coverage could not be verified',
    '无法确认天线检查的覆盖范围',
  ],
  connectivity_partial: [
    'The LVS connectivity summary is incomplete',
    'LVS 连通性汇总不完整',
  ],
  lec_status_conflict: ['Logic equivalence results disagree', '逻辑等价性检查结论不一致'],
  violation_total_unknown: [
    'The report does not establish a violation total',
    '报告未给出可确认的违例总数',
  ],
  violation_count_conflict: [
    'The violation total disagrees with the breakdown or details',
    '违例总数与分类统计或明细不一致',
  ],
  detail_unavailable: [
    'Detailed violation records could not be read',
    '无法读取违例明细',
  ],
  marker_limit: [
    'Violation markers exceed the inspection limit',
    '违例标记数量超过核查上限',
  ],
  marker_invalid: ['Some violation markers are invalid', '部分违例标记无效'],
  marker_location_partial: [
    'Some markers could not be mapped to the EGR grid',
    '部分标记无法映射到 EGR 网格',
  ],
  egr_map_unavailable: [
    'The EGR congestion grid is unavailable',
    '无法读取 EGR 拥塞网格',
  ],
  layout_scale_unknown: [
    'Missing layout scale for conversion to micrometres',
    '缺少版图比例，无法换算为微米',
  ],
  layout_frame_mismatch: [
    'The layout coordinate systems do not match',
    '版图坐标系不一致，无法进行空间关联',
  ],
  intersection_limit: [
    'Cross-check overlap analysis exceeded its limit',
    '跨检查重叠计算超出上限',
  ],
  region_limit: ['Violation region analysis exceeded its limit', '违例区域统计超出上限'],
  emir_count_conflict: [
    'EM violation counts differ between reports',
    '电迁移违例数量与汇总不一致',
  ],
  power_coverage_partial: [
    'Some power corners or groups are missing from the report',
    '报告仅包含部分功耗分析角或分组',
  ],

  // Configuration and resource evidence
  missing_parameters: [
    'Parameter records are missing or unreadable',
    '参数记录缺失或无法读取',
  ],
  invalid_project_parameters: [
    'Project parameters failed validation',
    '项目参数未通过校验',
  ],
  modified_config: [
    'Generated configuration differs from the recorded file',
    '生成配置与已记录的文件不一致',
  ],
  missing_record: ['Missing recorded step parameters', '缺少步骤参数记录'],
  mismatched_record: ['Recorded parameters do not match this step', '参数记录与步骤不符'],
  incomplete_record: ['Recorded parameters are incomplete', '参数记录不完整'],
  unrecognized_record: ['Unrecognized parameter record', '无法识别参数记录'],
  invalid_record: ['Invalid parameter record', '参数记录无效'],
  invalid_value: ['Invalid recorded parameter value', '记录的参数值无效'],
  unverified_config: [
    'Generated configuration could not be verified',
    '无法核验生成配置',
  ],
  missing_config: ['Missing generated configuration', '缺少生成配置'],
  invalid_config: ['Invalid generated configuration', '生成配置无效'],
  divergent_config: ['Generated configurations disagree', '生成配置之间存在差异'],
  divergent_steps: [
    'Steps recorded different values for this parameter',
    '不同步骤为该参数记录了不同的值',
  ],
  journal_mismatch: [
    'The parameter change log does not match current values',
    '参数变更记录与当前取值不一致',
  ],
  baseline_mismatch: [
    'Parameter values differ from the baseline',
    '参数取值与基线不一致',
  ],
  attempt_mismatch: ['Resource samples do not match this run', '资源采样与本次运行不符'],
  rss_unavailable: ['No reliable peak RSS measurement', '缺少可信的峰值 RSS 实测值'],
  concurrency_unknown: ['Concurrent resource use is unknown', '无法确认并发资源占用'],
  host_unknown: ['The host was not recorded', '未记录运行主机信息'],
  host_changed: ['The host or CPU count changed', '运行主机或 CPU 数量已变化'],
  legacy_runtime: ['Elapsed time comes from an older run record', '耗时来自旧版运行记录'],
  single_observation: ['Only one measurement is available', '只有一次实测记录'],
  reused_generation: [
    'Repeated use of the same step result counts once',
    '复用同一份步骤结果只计一次',
  ],
  settings_changed: [
    'Resource samples used different settings',
    '资源样本的参数配置不同',
  ],
  'resource.oom_killed': [
    'Process terminated for lack of memory',
    '进程因内存不足被终止',
  ],
  'resource.out_of_memory': ['Insufficient memory', '可用内存不足'],
  'resource.host_protection': [
    'Host protection stopped the run',
    '主机保护机制已中止运行',
  ],
  'resource.job_timeout': ['Job time limit exceeded', '任务运行超时'],
  'resource.wall_timeout': ['Elapsed time limit exceeded', '实际运行时长超出限制'],
  'resource.startup_timeout': ['Startup time limit exceeded', '启动超时'],
  'resource.step_timeout': ['Step time limit exceeded', '步骤运行超时'],
}

export function qualityLabel(locale: QualityLocale, code: string): string {
  return Object.hasOwn(labels, code) ? labels[code]![locale === 'zh' ? 1 : 0] : code
}

export function qualityTone(code: string): AnalysisTone {
  switch (code) {
    case 'passed':
    case 'complete':
    case 'completed':
    case 'ready':
    case 'exported':
    case 'candidate':
    case 'verified':
      return 'good'
    case 'failed':
    case 'resource_stopped':
    case 'blocked':
    case 'gate_blocked':
    case 'conflict':
    case 'blocker':
      return 'bad'
    case 'partial':
    case 'warning':
    case 'review':
    case 'missing':
    case 'invalid':
    case 'stale':
    case 'excluded':
    case 'incompatible':
      return 'warn'
    default:
      return 'neutral'
  }
}

// Fixed decimal places would round small negative slack to zero.
const measured = () =>
  new Intl.NumberFormat(formatLocale(), {
    maximumSignificantDigits: 6,
    useGrouping: false,
  })

export function formatValue(value: number | null | undefined, unit = ''): string {
  if (value == null || !Number.isFinite(value)) return '—'
  const text =
    Number.isInteger(value) && !Object.is(value, -0)
      ? String(value)
      : measured().format(value)
  return text + (unit ? ' ' + unit : '')
}

export function slackPs(ns: number | null): string {
  if (ns == null) return '—'
  const ps = ns * 1000
  const rounded = Number(ps.toFixed(2))
  return rounded === 0 ? formatValue(ps, 'ps') : rounded + ' ps'
}
