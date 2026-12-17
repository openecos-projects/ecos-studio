import { checkMpc66Top, scanRtl, type RtlSource } from './verilog.js'

export const RTL_STUDIO_TARGET_CONTRACTS = ['generic', 'mpc66_v1'] as const
export type RtlStudioTargetContract = (typeof RTL_STUDIO_TARGET_CONTRACTS)[number]
export const RTL_STUDIO_CLOCK_MODES = ['auto', 'clocked', 'no_clock'] as const
export const RTL_STUDIO_MODES = ['generate', 'refine'] as const
export type RtlStudioClockMode = (typeof RTL_STUDIO_CLOCK_MODES)[number]
export type RtlStudioMode = (typeof RTL_STUDIO_MODES)[number]

export interface RtlStudioPreset {
  id: string
  title: string
  subtitle: string
  clockMode: RtlStudioClockMode
  targetContract?: RtlStudioTargetContract
  prompt: string
  topModuleHint: string
}

export const RTL_STUDIO_PRESETS: readonly RtlStudioPreset[] = [
  {
    id: 'sync_counter_8bit',
    title: '8 位可使能加减计数器',
    subtitle: '练习同步复位、使能与溢出',
    clockMode: 'clocked',
    topModuleHint: 'sync_counter_8bit',
    prompt:
      '设计 sync_counter_8bit，clk 上升沿、rst_n 同步低有效复位清零。en 为 1 时 up_down 为 1 加一、为 0 减一，否则保持 count[7:0]。加法溢出或减法下溢时回绕并输出一周期 carry 脉冲。',
  },
  {
    id: 'pwm_generator_8bit',
    title: '8 位占空比可编程 PWM 发生器',
    subtitle: '用 256 个时钟周期控制亮度',
    clockMode: 'clocked',
    topModuleHint: 'pwm_generator_8bit',
    prompt:
      '设计 pwm_generator_8bit，clk 上升沿、rst_n 同步低有效复位。en 为 1 时每 256 拍为一周期，前 duty[7:0] 拍 pwm_out 为高，末拍 period_tick 为高。复位或禁用时计数和输出清零。',
  },
  {
    id: 'comb_priority_enc_4bit',
    title: '无时钟 4 位优先编码器 + 偶校验',
    subtitle: '遍历 16 种输入，验证纯组合逻辑',
    clockMode: 'no_clock',
    topModuleHint: 'comb_priority_enc_4bit',
    prompt:
      '设计纯组合 comb_priority_enc_4bit，无时钟、无复位。输出 code[1:0] 为 req[3:0] 中最高有效请求位的编号，任意请求时 valid 为 1，否则 valid 和 code 清零。parity 为使 req 和 parity 合计有偶数个 1 的校验位。',
  },
  {
    id: 'mpc66_pwm_breather',
    title: 'MPC66 可编程呼吸灯 / PWM 外设',
    subtitle: '严格 mpc66-v1 五端口，支持占空比与呼吸模式',
    clockMode: 'clocked',
    targetContract: 'mpc66_v1',
    topModuleHint: 'mpc66_pwm_breather',
    prompt: `设计 mpc66_pwm_breather，严格遵守 mpc66-v1 五端口规范，输入 clock、reset（高有效）、io_in[65:0]，输出 io_out[65:0]、io_oe[65:0]。
在 clock 上升沿采样。io_in[8] 为使能，禁用时清零。每 256 拍为一个 PWM 周期，前 N 拍为高。io_in[9] 为 0 时 N 取 io_in[7:0] 的占空比设定值，为 1 时进入呼吸模式，N 从 0 开始每周期加 1，达到 255 后逐周期减 1，到 0 后重复。
io_out[0] 输出 PWM，io_out[8:1] 指示当前占空比 N。复位期间清零且 io_oe = 66'd0，正常工作时仅驱动 io_oe[8:0] = 9'h1ff。其余输出位和使能位恒为 0。`,
  },
  {
    id: 'mpc66_gpio_fsm',
    title: 'MPC66 GPIO 计数与状态机外设',
    subtitle: '严格 mpc66-v1 五端口，含同步使能与流水状态输出',
    clockMode: 'clocked',
    targetContract: 'mpc66_v1',
    topModuleHint: 'mpc66_gpio_fsm',
    prompt: `设计 mpc66_gpio_fsm，严格遵守 mpc66-v1 五端口规范，输入 clock、reset（高有效）、io_in[65:0]，输出 io_out[65:0]、io_oe[65:0]。
在 clock 上升沿，复位优先，其次 io_in[10] 为 1 时同步装载预置值 io_in[9:2]，否则当 io_in[0] 使能时按 io_in[1] 方向计数（1 加、0 减），未使能时保持。
io_out[7:0] 输出 8 位计数，io_out[9:8] 输出 2 位状态机的寄存状态（00 保持、01 加、10 减、11 装载），io_out[10] 在上溢或下溢回绕时输出一拍脉冲。复位期间清零且 io_oe = 66'd0，正常工作时仅驱动 io_oe[10:0] = 11'h7ff。其余输出位和使能位恒为 0。`,
  },
]

export interface RtlStudioMpc66Issue {
  severity: 'error' | 'warning'
  code?: string
  file?: string
  message: string
  hint?: string
}

export interface RtlStudioMpc66Check {
  checked: boolean
  passed: boolean
  summary: string
  issues: RtlStudioMpc66Issue[]
}

export type RtlStudioSimulationFailureKind =
  | 'compile'
  | 'assertion'
  | 'timeout'
  | 'xz_unknown'
  | 'none'

export interface RtlStudioWaveformSignalSummary {
  name: string
  width: number
  transitions: number
  lastValue: string
  hasUnknown: boolean
}

export interface RtlStudioWaveformTailEvent {
  time: number
  changes: Record<string, string>
}

export interface RtlStudioWaveformSummaryMeta {
  timescale: string
  endTime: number
  signalCount: number
  totalTransitions: number
  truncated: boolean
}

export interface RtlStudioSimulationDiagnostics {
  failureKind: RtlStudioSimulationFailureKind
  failedChecks: string[]
  xzSignals: string[]
  totalTransitions?: number
  signals: RtlStudioWaveformSignalSummary[]
  tailEvents: RtlStudioWaveformTailEvent[]
  summary: string
  waveformSummary?: RtlStudioWaveformSummaryMeta
}

export interface RtlStudioDraftFileInput {
  path: string
  kind: 'rtl' | 'testbench'
  content: string
}

export interface RtlStudioFileDraft extends RtlStudioDraftFileInput {
  isNew: boolean
  baseSha256: string | null
  unifiedDiff: string
  addedLines: number
  removedLines: number
}

export interface RtlStudioDraftSummary {
  topModule: string
  clockPort: string | null
  noClock: boolean
  summary: string
  targetContract?: RtlStudioTargetContract
  files: RtlStudioDraftFileInput[]
}

export function checkMpc66PortContract(
  files: readonly RtlSource[],
  topModule?: string | null,
): RtlStudioMpc66Check {
  return checkMpc66Top(scanRtl(files, topModule))
}

function offlineDraft(
  topModule: string,
  clockPort: string | null,
  rtl: string,
  bench: string,
): RtlStudioDraftSummary {
  const preset = RTL_STUDIO_PRESETS.find((item) => item.id === topModule)!
  const timescale = '`timescale 1ns/1ps\n'
  return {
    topModule,
    clockPort,
    noClock: clockPort === null,
    targetContract: preset.targetContract ?? 'generic',
    summary: preset.subtitle,
    files: [
      { path: `rtl/${topModule}.v`, kind: 'rtl', content: timescale + rtl },
      {
        path: `rtl/tb_${topModule}.v`,
        kind: 'testbench',
        content: `${timescale}module tb_${topModule};
${bench}
  initial begin
    $dumpfile("sim.vcd");
    $dumpvars(0, tb_${topModule});
  end
  initial #500000 $fatal(1, "TIMEOUT");
endmodule
`,
      },
    ],
  }
}

export const RTL_STUDIO_OFFLINE_TEMPLATES: Readonly<
  Record<string, RtlStudioDraftSummary | undefined>
> = {
  sync_counter_8bit: offlineDraft(
    'sync_counter_8bit',
    'clk',
    `module sync_counter_8bit(
  input wire clk, rst_n, en, up_down,
  output reg [7:0] count,
  output reg carry
);
  always @(posedge clk) begin
    if (!rst_n) begin
      count <= 8'd0;
      carry <= 1'b0;
    end else if (en) begin
      count <= up_down ? count + 8'd1 : count - 8'd1;
      carry <= up_down ? &count : ~|count;
    end else begin
      carry <= 1'b0;
    end
  end
endmodule
`,
    `  reg clk = 0, rst_n = 0, en = 0, up_down = 0;
  wire [7:0] count;
  wire carry;
  sync_counter_8bit dut(clk, rst_n, en, up_down, count, carry);
  always #5 clk = ~clk;
  task check;
    input [7:0] value;
    input pulse;
    begin
      @(negedge clk);
      if ({carry, count} !== {pulse, value})
        $fatal(1, "FAIL: count=%d carry=%b expected %d %b", count, carry, value, pulse);
    end
  endtask
  initial begin
    check(0, 0);
    rst_n = 1; en = 1;
    check(255, 1);
    en = 0;
    check(255, 0);
    en = 1; up_down = 1;
    check(0, 1);
    check(1, 0);
    rst_n = 0;
    check(0, 0);
    $display("PASS");
    $finish;
  end`,
  ),
  comb_priority_enc_4bit: offlineDraft(
    'comb_priority_enc_4bit',
    null,
    `module comb_priority_enc_4bit(
  input wire [3:0] req,
  output wire [1:0] code,
  output wire valid, parity
);
  assign valid = |req;
  assign code = req[3] ? 2'd3 : req[2] ? 2'd2 : req[1] ? 2'd1 : 2'd0;
  assign parity = ^req;
endmodule
`,
    `  reg [3:0] req;
  wire [1:0] code;
  wire valid, parity;
  integer i, j;
  reg [1:0] expected;
  comb_priority_enc_4bit dut(req, code, valid, parity);
  initial begin
    for (i = 0; i < 16; i = i + 1) begin
      req = i[3:0];
      expected = 0;
      for (j = 0; j < 4; j = j + 1)
        if (req[j]) expected = j[1:0];
      #1;
      if (code !== expected || valid !== (i != 0) || ^{req, parity} !== 1'b0)
        $fatal(1, "FAIL: req=%b code=%d valid=%b parity=%b", req, code, valid, parity);
    end
    $display("PASS");
    $finish;
  end`,
  ),
  mpc66_pwm_breather: offlineDraft(
    'mpc66_pwm_breather',
    'clock',
    `module mpc66_pwm_breather(
  input wire clock, reset,
  input wire [65:0] io_in,
  output wire [65:0] io_out, io_oe
);
  wire enable = io_in[8];
  wire breathe = io_in[9];
  wire unused = &{1'b0, io_in[65:10]};
  reg [7:0] phase, level;
  reg descending;
  reg [8:0] outputs;
  wire [7:0] duty = breathe ? level : io_in[7:0];

  always @(posedge clock) begin
    if (reset || !enable) begin
      outputs <= 9'd0;
      phase <= 8'd0;
      level <= 8'd0;
      descending <= 1'b0;
    end else begin
      outputs <= {duty, phase < duty};
      phase <= phase + 8'd1;
      if (!breathe) begin
        level <= 8'd0;
        descending <= 1'b0;
      end else if (&phase) begin
        if (level == 8'd255) begin
          level <= 8'd254;
          descending <= 1'b1;
        end else if (level == 8'd0) begin
          level <= 8'd1;
          descending <= 1'b0;
        end else begin
          level <= descending ? level - 8'd1 : level + 8'd1;
        end
      end
    end
  end
  assign io_out = reset ? 66'd0 : {57'd0, outputs};
  assign io_oe = reset ? 66'd0 : {57'd0, 9'h1ff};
endmodule
`,
    `  reg clock = 0, reset = 1;
  reg [65:0] io_in = 0;
  wire [65:0] io_out, io_oe;
  integer cycle;
  mpc66_pwm_breather dut(clock, reset, io_in, io_out, io_oe);
  always #5 clock = ~clock;
  task check;
    input [7:0] level;
    input pwm;
    begin
      #1;
      if (io_out !== {57'd0, level, pwm} || io_oe !== (reset ? 66'd0 : 66'h1ff))
        $fatal(1, "FAIL: io_out=%h io_oe=%h expected level=%d pwm=%b", io_out, io_oe, level, pwm);
    end
  endtask
  initial begin
    @(negedge clock);
    check(0, 0);
    reset = 0; io_in = 66'h103;
    for (cycle = 0; cycle < 257; cycle = cycle + 1) begin
      @(negedge clock);
      check(3, cycle % 256 < 3);
    end
    io_in = 0;
    @(negedge clock);
    check(0, 0);
    io_in = 66'h300;
    @(negedge clock);
    check(0, 0);
    repeat (256) @(negedge clock);
    check(1, 1);
    @(negedge clock);
    check(1, 0);
    reset = 1;
    @(negedge clock);
    check(0, 0);
    $display("PASS");
    $finish;
  end`,
  ),
}

function failedLines(log: string, limit: number, knownFailure: boolean) {
  const lines = new Set<string>()
  const marker =
    /\b(?:FAIL(?:ED)?|FATAL|ERRORS?|ASSERT(?:ION)?(?:\s+FAILED)?|MISMATCH|TIMEOUT)\b|\$fatal/i
  const compileError =
    /\b(?:malformed statement|unable to (?:bind|find)|unknown module|invalid module|syntax error|no such file|has already been declared)\b/i
  for (const match of log.matchAll(/[^\r\n]+/g)) {
    if (lines.size >= limit) break
    const line = match[0]
      .replace(/\p{Cc}\[[\d;]*m/gu, '')
      .replace(/\p{Cc}/gu, '')
      .trim()
    const diagnostic = line.replace(
      /\b(?:no|0)\s+(?:errors?|failures?|mismatches|failed)\b|\b(?:errors?|failures?|failed)\s*[:=]\s*0\b/gi,
      '',
    )
    if (
      marker.test(diagnostic) ||
      compileError.test(line) ||
      (knownFailure && /\bexpected\b/i.test(line))
    )
      lines.add(line.slice(0, 200))
  }
  return [...lines]
}

const labels = {
  none: '仿真通过',
  compile: '编译失败',
  timeout: '仿真超时',
  xz_unknown: '仿真失败（X/Z 未知值）',
  assertion: '自检失败',
}

export function classifySimulationOutput(
  input: {
    compiled: boolean
    timedOut?: boolean
    stdout?: string
    stderr?: string
    exitCode?: number | null
    xzSignals?: string[]
  },
  options?: { passed?: boolean; maxFailedChecks?: number },
): Pick<RtlStudioSimulationDiagnostics, 'failureKind' | 'failedChecks' | 'summary'> {
  const { compiled, timedOut, stdout = '', stderr = '', exitCode, xzSignals = [] } = input
  const log = stderr + '\n' + stdout
  // Web runners can supply an authoritative verdict, e.g. for transient X during reset.
  const failedChecks = options?.passed
    ? []
    : failedLines(
        log,
        options?.maxFailedChecks ?? 8,
        options?.passed === false || !compiled || !!exitCode,
      )
  let failureKind: RtlStudioSimulationFailureKind
  if (options?.passed) failureKind = 'none'
  else if (!compiled) failureKind = 'compile'
  else if (timedOut || /\bTIMEOUT\b/i.test(log)) failureKind = 'timeout'
  else if (
    xzSignals.length &&
    (!failedChecks.length ||
      failedChecks.some((line) =>
        /(?:=[xz]+|\b[xz]{2,}\b|\bunknown\b|\bhigh-?z\b)/i.test(line),
      ))
  )
    failureKind = 'xz_unknown'
  else if (
    failedChecks.length ||
    (exitCode !== undefined && exitCode !== 0) ||
    options?.passed === false
  )
    failureKind = 'assertion'
  else failureKind = 'none'

  const parts = [labels[failureKind]]
  if (failureKind !== 'none') parts.push('失败检查 ' + failedChecks.length + ' 条')
  if (xzSignals.length)
    parts.push(
      'X/Z 信号 ' +
        xzSignals.slice(0, 3).join('、') +
        (xzSignals.length > 3 ? ' 等' : ''),
    )
  return { failureKind, failedChecks, summary: parts.join('；') }
}
