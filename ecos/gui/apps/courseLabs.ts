import type { BuiltinDemoTemplate } from '@ecos/ai-core/demos'

// Course inputs mirror ecc_web/templates. Testbenches and notes are excluded from synthesis.
type Lab = BuiltinDemoTemplate & { rubric: string[] }
const labs: Lab[] = [
  {
    id: 'uart_tx_lab',
    name: 'UART 发送实验 · 8N1',
    description: '对照两帧波形，验证起始位、位宽和停止位。',
    category: 'starter',
    difficulty: 'beginner',
    tags: ['课程实验', 'UART', '自检'],
    designName: 'uart_tx_lab',
    topModule: 'uart_tx_lab',
    clockPort: 'clk',
    frequencyMhz: 50,
    noClock: false,
    mpcContractVersion: null,
    flowPreset: 'rtl2gds',
    skipSteps: ['emir'],
    params: [],
    defaultWorkspace: {
      workspaceId: 'ws_uart_tx_lab',
      from: 'synthesis',
      to: 'synthesis',
      sets: ['floorplan.core_util=0.55'],
    },
    rubric: [
      '运行自检并观察 A5 和 3C',
      '修改分频并定位首个错误周期',
      '恢复每位 4 周期并复测',
    ],
    files: [
      {
        path: 'rtl/uart_tx_lab.v',
        kind: 'rtl',
        content: `// SPDX-License-Identifier: MIT
// One start bit, eight data bits (LSB first), one stop bit.
module uart_tx_lab (
  input clk, reset, start,
  input [7:0] data,
  output wire tx, busy
);
  localparam CLKS_PER_BIT = 4;
  reg [9:0] frame;
  reg [3:0] bits_left;
  reg [7:0] ticks;
  assign busy = bits_left != 0;
  assign tx = busy ? frame[0] : 1'b1;

  always @(posedge clk) begin
    if (reset) begin
      bits_left <= 0;
      ticks <= 0;
      frame <= 0;
    end else if (!busy && start) begin
      frame <= {1'b1, data, 1'b0};
      bits_left <= 10;
      ticks <= 0;
    end else if (busy) begin
      if (ticks == CLKS_PER_BIT - 1) begin
        frame <= {1'b1, frame[9:1]};
        bits_left <= bits_left - 1'b1;
        ticks <= 0;
      end else ticks <= ticks + 1'b1;
    end
  end
endmodule
`,
      },
      {
        path: 'tb_uart_tx_lab.v',
        kind: 'testbench',
        content: `// SPDX-License-Identifier: MIT
\`timescale 1ns/1ns
module tb_uart_tx_lab;
  reg clk = 0, reset = 1, start = 0;
  reg [7:0] data;
  reg [9:0] expected;
  wire tx, busy;
  integer i, j, cycle;
  uart_tx_lab dut(clk, reset, start, data, tx, busy);
  always #10 clk = !clk;
  initial begin
    $dumpfile("dump.vcd");
    $dumpvars(1, tb_uart_tx_lab);
    @(negedge clk);
    reset = 0;
    cycle = 0;
    for (j = 0; j < 2; j = j + 1) begin
      data = j ? 8'h3c : 8'ha5;
      expected = {1'b1, data, 1'b0};
      start = 1;
      for (i = 0; i < 40; i = i + 1) begin
        @(negedge clk);
        start = 0;
        cycle = cycle + 1;
        if (busy !== 1 || tx !== expected[i/4])
          $fatal(1, "MISMATCH cycle=%0d", cycle);
        $display("SAMPLE %b", tx);
      end
      @(negedge clk);
      cycle = cycle + 1;
      if (tx !== 1 || busy !== 0) $fatal(1, "MISMATCH cycle=%0d", cycle);
    end
    $display("PASS uart_tx_lab");
    $finish;
  end
endmodule
`,
      },
      {
        path: 'filelist.f',
        kind: 'aux',
        content: `uart_tx_lab.v
`,
      },
    ],
  },
  {
    id: 'ysyx_util_rescue_lab',
    name: 'YSYX 利用率救援实验',
    description: '用双读寄存器堆练习高密度布局。溢出取决于工具版本和映射结果。',
    category: 'starter',
    difficulty: 'advanced',
    tags: ['课程实验', 'YSYX', '利用率救援'],
    designName: 'ysyx_util_rescue_lab',
    topModule: 'ysyx_util_rescue_lab',
    clockPort: 'clk',
    frequencyMhz: 50,
    noClock: false,
    mpcContractVersion: null,
    flowPreset: 'rtl2gds',
    skipSteps: ['emir'],
    params: [],
    defaultWorkspace: {
      workspaceId: 'ws_ysyx_util_rescue_lab',
      from: 'synthesis',
      to: 'timing_optimization',
      sets: ['floorplan.core_util=0.78'],
    },
    rubric: [
      '以 0.78 运行至时序优化',
      '检查 Sizer 利用率和日志',
      '从 pre_floorplan 派生 0.55，保持时钟并比较面积',
    ],
    files: [
      {
        path: 'rtl/ysyx_util_rescue_lab.v',
        kind: 'rtl',
        content: `// SPDX-License-Identifier: MIT
// CPU-style dual-read register file and forwarding path, no SRAM macros.
module ysyx_util_rescue_lab (
  input clk, write_enable,
  input [4:0] rd, rs1, rs2,
  input [31:0] write_data,
  output [31:0] sum, difference
);
  reg [31:0] registers [1:31];
  always @(posedge clk)
    if (write_enable && rd != 0) registers[rd] <= write_data;

  wire [31:0] a = rs1 == 0 ? 0 :
    (write_enable && rd == rs1 ? write_data : registers[rs1]);
  wire [31:0] b = rs2 == 0 ? 0 :
    (write_enable && rd == rs2 ? write_data : registers[rs2]);
  assign sum = a + b;
  assign difference = a - b;
endmodule
`,
      },
      {
        path: 'tb_ysyx_util_rescue_lab.v',
        kind: 'testbench',
        content: `// SPDX-License-Identifier: MIT
\`timescale 1ns/1ns
module tb_ysyx_util_rescue_lab;
  reg clk = 0, we = 1;
  reg [4:0] rd = 1;
  reg [31:0] data = 42;
  wire [31:0] sum, difference;
  ysyx_util_rescue_lab dut(clk, we, rd, 5'd1, 5'd2, data, sum, difference);
  always #10 clk = !clk;
  initial begin
    $dumpfile("dump.vcd");
    $dumpvars(0, tb_ysyx_util_rescue_lab);
    @(negedge clk);
    rd = 2;
    data = 7;
    #1;
    if (sum !== 49 || difference !== 35) $fatal(1, "forwarding failed");
    @(negedge clk);
    we = 0;
    data = 0;
    #1;
    if (sum !== 49 || difference !== 35) $fatal(1, "register read failed");
    $display("PASS: register file");
    $finish;
  end
endmodule
`,
      },
      {
        path: 'filelist.f',
        kind: 'aux',
        content: `ysyx_util_rescue_lab.v
`,
      },
    ],
  },
]

export const courseLabs = labs.map(({ rubric, ...lab }) => {
  const expectedEndStep = lab.defaultWorkspace.to!
  // Both course flows stop before routing.
  const skippedChecks = [
    'emir',
    'lvs',
    'drc',
    'antenna_check',
    'post_route_lec',
    'sta',
    'power_analysis',
  ]
  const notes = [
    '# ' + lab.name,
    lab.description,
    '## 自检',
    '在 rtl 目录运行 `iverilog -g2012 -s tb_' +
      lab.id +
      ' -o sim -f filelist.f tb_' +
      lab.id +
      '.v && vvp sim`。',
    '## 评分标准',
    ...rubric.map((item) => '- ' + item),
    '目标终点 ' +
      expectedEndStep +
      '。跳过或未覆盖 ' +
      skippedChecks.join('、') +
      '。实验结果不代表签核。',
    '',
  ]
  return {
    ...lab,
    educationalGoal: lab.description,
    expectedEndStep,
    skippedChecks,
    files: [
      ...lab.files,
      { path: 'LAB.md', kind: 'aux' as const, content: notes.join('\n') },
    ],
  }
})
