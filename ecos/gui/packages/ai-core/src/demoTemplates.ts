// Studio PlaceOpt adaptation of the upstream demo template mirror.
// Upstream manifest SHA-256: a225e7f0383e39e42759e872200cc6c8dd127c0358a64e1d8571726663240a12

export type DemoTemplateCategory =
  | 'starter'
  | 'mpc66'
  | 'peripheral'
  | 'no_clock'
  | 'macro'
export type DemoTemplateDifficulty = 'beginner' | 'intermediate' | 'advanced'

export interface DemoTemplateFile {
  path: string
  content: string
  kind: 'rtl' | 'testbench' | 'aux'
}

export interface BuiltinDemoTemplate {
  id: string
  name: string
  description: string
  rubric?: readonly string[]
  category: DemoTemplateCategory
  difficulty: DemoTemplateDifficulty
  tags: readonly string[]
  designName: string
  topModule: string
  clockPort: string | null
  frequencyMhz: number | null
  noClock: boolean
  mpcContractVersion: string | null
  flowPreset: string
  skipSteps: readonly string[]
  params: readonly string[]
  defaultWorkspace: {
    workspaceId: string
    from?: string
    to?: string
    sets?: readonly string[]
  }
  files: readonly DemoTemplateFile[]
}

export const DEMO_TEMPLATE_CATEGORIES: ReadonlyArray<{
  id: 'all' | DemoTemplateCategory
  label: string
}> = [
  { id: 'all', label: '全部' },
  { id: 'starter', label: '快速入门' },
  { id: 'mpc66', label: 'MPC66 投片' },
  { id: 'peripheral', label: '外设与调参' },
  { id: 'no_clock', label: '无时钟组合' },
  { id: 'macro', label: '硬核摆宏' },
]

// prettier-ignore
export const BUILTIN_DEMO_TEMPLATES: readonly BuiltinDemoTemplate[] = [
  {
    "id": "gcd",
    "name": "GCD",
    "description": "计算两个 16 位无符号整数的最大公约数，内置 RTL、时钟约束和可直接运行的 RTL 到 GDS 工作区。",
    "category": "starter",
    "difficulty": "beginner",
    "tags": [
      "GCD",
      "RTL 到 GDS"
    ],
    "designName": "gcd",
    "topModule": "gcd",
    "clockPort": "clk",
    "frequencyMhz": 100,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [],
    "defaultWorkspace": {
      "workspaceId": "ws_gcd",
      "sets": [
        "floorplan.core_util=0.6",
        "cts.max_fanout=20",
        "placement:place.target_density=0.2"
      ]
    },
    "files": [
      {
        "path": "rtl/gcd.v",
        "content": "module gcd (\n  input  wire        clk,\n  input  wire [31:0] req_msg,\n  output wire        req_rdy,\n  input  wire        req_val,\n  input  wire        reset,\n  output wire [15:0] resp_msg,\n  input  wire        resp_rdy,\n  output wire        resp_val\n);\n  localparam [1:0] IDLE = 2'd0, CALCULATE = 2'd1, DONE = 2'd2;\n\n  reg [1:0] state;\n  reg [15:0] a;\n  reg [15:0] b;\n\n  assign req_rdy = state == IDLE;\n  assign resp_val = state == DONE;\n  assign resp_msg = a;\n\n  always @(posedge clk) begin\n    if (reset) begin\n      state <= IDLE;\n      a <= 16'd0;\n      b <= 16'd0;\n    end else begin\n      case (state)\n        IDLE: begin\n          if (req_val) begin\n            a <= req_msg[31:16];\n            b <= req_msg[15:0];\n            state <= CALCULATE;\n          end\n        end\n        CALCULATE: begin\n          // Euclid's algorithm using a comparison, swap and subtraction.\n          if (b == 16'd0) begin\n            state <= DONE;\n          end else if (a < b) begin\n            a <= b;\n            b <= a;\n          end else begin\n            a <= a - b;\n          end\n        end\n        DONE: begin\n          if (resp_rdy) begin\n            state <= IDLE;\n          end\n        end\n        default: state <= IDLE;\n      endcase\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_gcd.v",
        "content": "`timescale 1ns/1ps\n\nmodule tb_gcd;\n  reg clk = 0;\n  reg reset = 1;\n  reg [31:0] req_msg = 0;\n  reg req_val = 0;\n  reg resp_rdy = 0;\n  wire req_rdy;\n  wire [15:0] resp_msg;\n  wire resp_val;\n\n  gcd dut (\n    .clk(clk), .reset(reset),\n    .req_msg(req_msg), .req_val(req_val), .req_rdy(req_rdy),\n    .resp_msg(resp_msg), .resp_val(resp_val), .resp_rdy(resp_rdy)\n  );\n\n  always #5 clk = ~clk;\n\n  task check_gcd;\n    input [15:0] a, b, expected;\n    begin\n      while (req_rdy !== 1'b1) @(negedge clk);\n      req_msg = {a, b};\n      req_val = 1;\n      @(negedge clk);\n      req_val = 0;\n      while (resp_val !== 1'b1) @(negedge clk);\n      if (resp_msg !== expected)\n        $fatal(1, \"gcd(%0d, %0d) = %0d, expected %0d\", a, b, resp_msg, expected);\n      $display(\"PASS: gcd(%0d, %0d) = %0d\", a, b, resp_msg);\n      resp_rdy = 1;\n      @(negedge clk);\n      resp_rdy = 0;\n    end\n  endtask\n\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_gcd);\n    repeat (2) @(negedge clk);\n    reset = 0;\n    check_gcd(48, 18, 6);\n    check_gcd(270, 192, 6);\n    check_gcd(105, 35, 35);\n    $finish;\n  end\n\n  initial begin\n    #10000;\n    $fatal(1, \"GCD testbench watchdog expired\");\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "gcd.v\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "mpc66_blink",
    "name": "ICS55 9T MPC 槽位极速起步 (mpc66_blink)",
    "description": "ICS55 9T MPC 槽位极速起步示例，严格遵循 mpc66-v1 五端口规范（clock/reset/io_in/io_out/io_oe），内置心跳闪烁计数器与可交互 IO 环回，开箱 15 分钟即可跑通 RTL 到 55nm GDS 版图与流片体检。",
    "category": "mpc66",
    "difficulty": "beginner",
    "tags": [
      "MPC66",
      "心跳闪烁",
      "IO 环回"
    ],
    "designName": "mpc66_blink",
    "topModule": "mpc66_blink",
    "clockPort": "clock",
    "frequencyMhz": 50,
    "noClock": false,
    "mpcContractVersion": "mpc66_v1",
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [
      "floorplan.core_util=0.15"
    ],
    "defaultWorkspace": {
      "workspaceId": "ws_mpc66",
      "sets": [
        "floorplan.core_util=0.15",
        "cts.max_fanout=16",
        "placement:place.target_density=0.55"
      ]
    },
    "files": [
      {
        "path": "rtl/mpc66_blink.v",
        "content": "// ICS55 9T MPC Slot Quick-Start Example (mpc66-v1 five-port contract)\n// - Strictly exposes only: clock, reset, io_in[65:0], io_out[65:0], io_oe[65:0]\n// - Active-high async reset drives io_oe = 66'b0 and deterministic state\n// - Output pins io_out[15:0] (io_oe[15:0] = 16'hFFFF when not in reset):\n//     io_out[0]    : cycle heartbeat toggle\n//     io_out[7:1]  : selectable-rate blink counter pattern (rate = io_in[18:16])\n//     io_out[15:8] : registered input echo of io_in[23:16] (inverted when io_in[24]=1)\n// - Input pins io_in[24:16] (io_oe[65:16] = 50'b0 to prevent bus contention):\n//     io_in[18:16] : blink divider tap selector (0..7)\n//     io_in[23:16] : 8-bit user switch / stimulus input echoed to io_out[15:8]\n//     io_in[24]    : invert mask for io_out[15:8] echo\n\nmodule mpc66_blink (\n  input  wire        clock,\n  input  wire        reset,\n  input  wire [65:0] io_in,\n  output wire [65:0] io_out,\n  output wire [65:0] io_oe\n);\n  localparam [65:0] OUTPUT_MASK = 66'hFFFF;\n\n  reg        heartbeat;\n  reg [23:0] div_cnt;\n  reg [6:0]  blink_pattern;\n  reg [7:0]  echo_reg;\n\n  reg        blink_tick;\n\n  always @(*) begin\n    case (io_in[18:16])\n      3'd0: blink_tick = 1'b1;\n      3'd1: blink_tick = (div_cnt[3:0]  == 4'hF);\n      3'd2: blink_tick = (div_cnt[7:0]  == 8'hFF);\n      3'd3: blink_tick = (div_cnt[11:0] == 12'hFFF);\n      3'd4: blink_tick = (div_cnt[15:0] == 16'hFFFF);\n      3'd5: blink_tick = (div_cnt[19:0] == 20'hFFFFF);\n      3'd6: blink_tick = (div_cnt[21:0] == 22'h3FFFFF);\n      default: blink_tick = (div_cnt[23:0] == 24'hFFFFFF);\n    endcase\n  end\n\n  always @(posedge clock or posedge reset) begin\n    if (reset) begin\n      heartbeat     <= 1'b0;\n      div_cnt       <= 24'd0;\n      blink_pattern <= 7'b0000001;\n      echo_reg      <= 8'd0;\n    end else begin\n      heartbeat <= ~heartbeat;\n      div_cnt   <= div_cnt + 24'd1;\n      if (blink_tick) begin\n        blink_pattern <= {blink_pattern[5:0], blink_pattern[6]};\n      end\n      echo_reg <= io_in[24] ? ~io_in[23:16] : io_in[23:16];\n    end\n  end\n\n  assign io_out = {50'd0, echo_reg, blink_pattern, heartbeat};\n  wire [65:0] oe_value = reset ? 66'b0 : OUTPUT_MASK;\n`ifdef SYNTHESIS\n  // Keep one 9T driver per active pin. A shared enable would drive 16 x 0.2 pF.\n  genvar bit_index;\n  generate\n    for (bit_index = 0; bit_index < 16; bit_index = bit_index + 1) begin : g_oe\n      BUFX8_9TSVT u_oe (.A(oe_value[bit_index]), .Y(io_oe[bit_index]));\n    end\n  endgenerate\n  assign io_oe[65:16] = oe_value[65:16];\n`else\n  assign io_oe = oe_value;\n`endif\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_mpc66_blink.v",
        "content": "`timescale 1ns/1ps\n\nmodule tb_mpc66_blink;\n  reg clock = 0;\n  reg reset = 1;\n  reg [65:0] io_in = 0;\n  wire [65:0] io_out, io_oe;\n\n  mpc66_blink dut (\n    .clock(clock), .reset(reset), .io_in(io_in), .io_out(io_out), .io_oe(io_oe)\n  );\n\n  always #5 clock = ~clock;\n\n  task check_outputs;\n    input [65:0] expected_out, expected_oe;\n    begin\n      if (io_out !== expected_out || io_oe !== expected_oe)\n        $fatal(1, \"io_out=%h io_oe=%h, expected %h / %h\", io_out, io_oe, expected_out, expected_oe);\n    end\n  endtask\n\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_mpc66_blink);\n    repeat (2) @(negedge clock);\n    check_outputs(66'h0002, 66'd0);\n\n    reset = 0;\n    io_in[23:16] = 8'ha0;\n    @(negedge clock);\n    check_outputs(66'ha005, 66'hffff);\n\n    io_in[24] = 1;\n    @(negedge clock);\n    check_outputs(66'h5f08, 66'hffff);\n\n    reset = 1;\n    #1;\n    check_outputs(66'h0002, 66'd0);\n    $display(\"PASS: mpc66_blink reset, heartbeat, echo and output enables\");\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "mpc66_blink.v\n",
        "kind": "aux"
      },
      {
        "path": "macro.json",
        "content": "{\n  \"describe\": \"ICS55 9T MPC 槽位极速起步示例：心跳分频闪烁与可控 IO 环回演示\",\n  \"interface\": \"mpc66-v1\",\n  \"top\": \"mpc66_blink\",\n  \"rtl\": {\n    \"sources\": [\"rtl/mpc66_blink.v\"]\n  }\n}\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "uart_tx",
    "name": "UART 发送器 (含 FIFO)",
    "description": "8N1 串口发送器，内置波特率分频器与 8 字节同步 FIFO 缓冲，适合数字 IC 课程与外设模块后端实现实验。",
    "category": "peripheral",
    "difficulty": "intermediate",
    "tags": [
      "UART",
      "FIFO"
    ],
    "designName": "uart_tx",
    "topModule": "uart_tx_top",
    "clockPort": "clk",
    "frequencyMhz": 50,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [],
    "defaultWorkspace": {
      "workspaceId": "ws_uart",
      "sets": [
        "floorplan.core_util=0.55",
        "cts.max_fanout=20",
        "placement:place.target_density=0.25"
      ]
    },
    "files": [
      {
        "path": "rtl/uart_tx_fifo.v",
        "content": "module uart_tx_fifo (\n  input  wire       clk,\n  input  wire       rst_n,\n  input  wire       push,\n  input  wire [7:0] data_in,\n  input  wire       pop,\n  output wire [7:0] data_out,\n  output wire       full,\n  output wire       empty\n);\n  reg [7:0] entries [0:7];\n  reg [2:0] read_ptr;\n  reg [2:0] write_ptr;\n  reg [3:0] count;\n  wire write_entry = push && !full;\n  wire read_entry = pop && !empty;\n\n  assign full = count == 4'd8;\n  assign empty = count == 4'd0;\n  assign data_out = empty ? 8'd0 : entries[read_ptr];\n\n  always @(posedge clk) begin\n    if (!rst_n) begin\n      read_ptr <= 3'd0;\n      write_ptr <= 3'd0;\n      count <= 4'd0;\n    end else begin\n      if (write_entry) begin\n        entries[write_ptr] <= data_in;\n        write_ptr <= write_ptr + 3'd1;\n      end\n      if (read_entry)\n        read_ptr <= read_ptr + 3'd1;\n      case ({write_entry, read_entry})\n        2'b10: count <= count + 4'd1;\n        2'b01: count <= count - 4'd1;\n        default: count <= count;\n      endcase\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "rtl/uart_tx_top.v",
        "content": "module uart_tx_top (\n  input  wire        clk,\n  input  wire        rst_n,\n  input  wire [15:0] baud_div,\n  input  wire        tx_valid,\n  input  wire [7:0]  tx_data,\n  output wire        tx_ready,\n  output wire        tx_out,\n  output wire        tx_busy,\n  output wire        fifo_full,\n  output wire        fifo_empty\n);\n  wire [7:0] queued_data;\n  wire start_frame = !tx_busy && !fifo_empty;\n  reg [9:0] frame;\n  reg [3:0] bits_left;\n  reg [15:0] ticks_left;\n  reg [15:0] bit_reload;\n\n  assign tx_ready = !fifo_full;\n  assign tx_busy = bits_left != 4'd0;\n  assign tx_out = tx_busy ? frame[0] : 1'b1;\n\n  uart_tx_fifo fifo (\n    .clk(clk), .rst_n(rst_n),\n    .push(tx_valid && tx_ready), .data_in(tx_data),\n    .pop(start_frame), .data_out(queued_data),\n    .full(fifo_full), .empty(fifo_empty)\n  );\n\n  always @(posedge clk) begin\n    if (!rst_n) begin\n      frame <= 10'h3ff;\n      bits_left <= 4'd0;\n      ticks_left <= 16'd0;\n      bit_reload <= 16'd0;\n    end else if (start_frame) begin\n      // LSB first: start bit, eight data bits, then one stop bit.\n      frame <= {1'b1, queued_data, 1'b0};\n      bits_left <= 4'd10;\n      // Capture clock cycles per bit at frame start. Zero selects one cycle.\n      bit_reload <= baud_div == 16'd0 ? 16'd0 : baud_div - 16'd1;\n      ticks_left <= baud_div == 16'd0 ? 16'd0 : baud_div - 16'd1;\n    end else if (tx_busy) begin\n      if (ticks_left == 16'd0) begin\n        frame <= {1'b1, frame[9:1]};\n        bits_left <= bits_left - 4'd1;\n        ticks_left <= bit_reload;\n      end else begin\n        ticks_left <= ticks_left - 16'd1;\n      end\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_uart_tx.v",
        "content": "`timescale 1ns/1ps\n\nmodule tb_uart_tx;\n  localparam CYCLES_PER_BIT = 3;\n  reg clk = 0;\n  reg rst_n = 0;\n  reg [15:0] baud_div = CYCLES_PER_BIT;\n  reg tx_valid = 0;\n  reg [7:0] tx_data = 0;\n  wire tx_ready, tx_out, tx_busy, fifo_full, fifo_empty;\n\n  uart_tx_top dut (\n    .clk(clk), .rst_n(rst_n), .baud_div(baud_div), .tx_valid(tx_valid),\n    .tx_data(tx_data), .tx_ready(tx_ready), .tx_out(tx_out), .tx_busy(tx_busy),\n    .fifo_full(fifo_full), .fifo_empty(fifo_empty)\n  );\n\n  always #5 clk = ~clk;\n\n  task check_idle;\n    begin\n      if ({tx_out, tx_busy, tx_ready, fifo_empty, fifo_full} !== 5'b10110)\n        $fatal(1, \"Expected idle transmitter and empty FIFO\");\n    end\n  endtask\n\n  task check_frame;\n    input [7:0] data;\n    reg [9:0] expected;\n    integer bit_index, cycle_index;\n    begin\n      expected = {1'b1, data, 1'b0};\n      tx_data = data;\n      tx_valid = 1;\n      @(negedge clk);\n      tx_valid = 0;\n      @(negedge clk);\n      for (bit_index = 0; bit_index < 10; bit_index = bit_index + 1) begin\n        for (cycle_index = 0; cycle_index < CYCLES_PER_BIT; cycle_index = cycle_index + 1) begin\n          if (tx_busy !== 1'b1 || tx_out !== expected[bit_index])\n            $fatal(1, \"UART byte %h bit %0d cycle %0d\", data, bit_index, cycle_index);\n          @(negedge clk);\n        end\n      end\n      check_idle;\n      $display(\"PASS: UART frame %h\", data);\n    end\n  endtask\n\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_uart_tx);\n    repeat (2) @(negedge clk);\n    check_idle;\n    rst_n = 1;\n    check_frame(8'ha5);\n    check_frame(8'h3c);\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "uart_tx_fifo.v\nuart_tx_top.v\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "alu_regfile",
    "name": "32 位流水线 ALU + 寄存器堆",
    "description": "32 位多功能 ALU（加减、位运算、移位、比较）与 8×32 位双读单写寄存器堆，含两级流水与状态标志，适合面积/时序权衡与多 Workspace 调参对比。",
    "category": "peripheral",
    "difficulty": "intermediate",
    "tags": [
      "ALU",
      "寄存器堆",
      "流水线"
    ],
    "designName": "alu_regfile",
    "topModule": "alu_regfile_top",
    "clockPort": "clk",
    "frequencyMhz": 100,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [],
    "defaultWorkspace": {
      "workspaceId": "ws_alu",
      "sets": [
        "floorplan.core_util=0.55",
        "cts.max_fanout=20",
        "placement:place.target_density=0.25"
      ]
    },
    "files": [
      {
        "path": "rtl/alu32.v",
        "content": "module alu32 (\n  input  wire [3:0]  op,\n  input  wire [31:0] a,\n  input  wire [31:0] b,\n  output reg  [31:0] result,\n  output wire        zero,\n  output wire        negative,\n  output reg         carry,\n  output reg         overflow\n);\n  localparam [3:0] ADD = 4'd0, SUB = 4'd1, AND_OP = 4'd2, OR_OP = 4'd3,\n                   XOR_OP = 4'd4, SLL = 4'd5, SRL = 4'd6, SRA = 4'd7,\n                   SLT = 4'd8, SLTU = 4'd9;\n\n  assign zero = result == 32'd0;\n  assign negative = result[31];\n\n  always @* begin\n    result = 32'd0;\n    carry = 1'b0;\n    overflow = 1'b0;\n    case (op)\n      ADD: begin\n        {carry, result} = {1'b0, a} + {1'b0, b};\n        overflow = (a[31] == b[31]) && (result[31] != a[31]);\n      end\n      SUB: begin\n        result = a - b;\n        carry = a >= b; // Set when the unsigned subtraction needs no borrow.\n        overflow = (a[31] != b[31]) && (result[31] != a[31]);\n      end\n      AND_OP: result = a & b;\n      OR_OP: result = a | b;\n      XOR_OP: result = a ^ b;\n      SLL: result = a << b[4:0];\n      SRL: result = a >> b[4:0];\n      SRA: result = $signed(a) >>> b[4:0];\n      SLT: result = {31'd0, $signed(a) < $signed(b)};\n      SLTU: result = {31'd0, a < b};\n      default: result = 32'd0;\n    endcase\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "rtl/regfile8x32.v",
        "content": "module regfile8x32 (\n  input  wire        clk,\n  input  wire        rst_n,\n  input  wire        write_en,\n  input  wire [2:0]  write_addr,\n  input  wire [31:0] write_data,\n  input  wire [2:0]  read_addr_a,\n  input  wire [2:0]  read_addr_b,\n  output wire [31:0] read_data_a,\n  output wire [31:0] read_data_b\n);\n  reg [31:0] entries [0:7];\n  integer i;\n\n  assign read_data_a = entries[read_addr_a];\n  assign read_data_b = entries[read_addr_b];\n\n  always @(posedge clk) begin\n    if (!rst_n) begin\n      for (i = 0; i < 8; i = i + 1)\n        entries[i] <= 32'd0;\n    end else if (write_en) begin\n      entries[write_addr] <= write_data;\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "rtl/alu_regfile_top.v",
        "content": "module alu_regfile_top (\n  input  wire        clk,\n  input  wire        rst_n,\n  input  wire        write_en,\n  input  wire [2:0]  write_addr,\n  input  wire [31:0] write_data,\n  input  wire        op_valid,\n  input  wire [3:0]  op,\n  input  wire [2:0]  read_addr_a,\n  input  wire [2:0]  read_addr_b,\n  output reg         result_valid,\n  output reg  [31:0] result,\n  output reg         zero,\n  output reg         negative,\n  output reg         carry,\n  output reg         overflow\n);\n  wire [31:0] read_a, read_b;\n  wire [31:0] alu_result;\n  wire alu_zero, alu_negative, alu_carry, alu_overflow;\n  reg [31:0] operand_a, operand_b;\n  reg [3:0] stage_op;\n  reg stage_valid;\n\n  regfile8x32 registers (\n    .clk(clk), .rst_n(rst_n),\n    .write_en(write_en), .write_addr(write_addr), .write_data(write_data),\n    .read_addr_a(read_addr_a), .read_addr_b(read_addr_b),\n    .read_data_a(read_a), .read_data_b(read_b)\n  );\n\n  alu32 alu (\n    .op(stage_op), .a(operand_a), .b(operand_b), .result(alu_result),\n    .zero(alu_zero), .negative(alu_negative), .carry(alu_carry), .overflow(alu_overflow)\n  );\n\n  always @(posedge clk) begin\n    if (!rst_n) begin\n      stage_valid <= 1'b0;\n      stage_op <= 4'd0;\n      operand_a <= 32'd0;\n      operand_b <= 32'd0;\n      result_valid <= 1'b0;\n      result <= 32'd0;\n      zero <= 1'b0;\n      negative <= 1'b0;\n      carry <= 1'b0;\n      overflow <= 1'b0;\n    end else begin\n      // Stage 1 reads the register values before any write on this edge.\n      stage_valid <= op_valid;\n      if (op_valid) begin\n        stage_op <= op;\n        operand_a <= read_a;\n        operand_b <= read_b;\n      end\n\n      // Stage 2 registers the ALU result and its flags together.\n      result_valid <= stage_valid;\n      if (stage_valid) begin\n        result <= alu_result;\n        zero <= alu_zero;\n        negative <= alu_negative;\n        carry <= alu_carry;\n        overflow <= alu_overflow;\n      end\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_alu_regfile.v",
        "content": "`timescale 1ns/1ps\n\nmodule tb_alu_regfile;\n  reg clk = 0;\n  reg rst_n = 0;\n  reg write_en = 0;\n  reg [2:0] write_addr = 0;\n  reg [31:0] write_data = 0;\n  reg op_valid = 0;\n  reg [3:0] op = 0;\n  reg [2:0] read_addr_a = 1, read_addr_b = 2;\n  wire result_valid, zero, negative, carry, overflow;\n  wire [31:0] result;\n\n  alu_regfile_top dut (\n    .clk(clk), .rst_n(rst_n), .write_en(write_en), .write_addr(write_addr),\n    .write_data(write_data), .op_valid(op_valid), .op(op), .read_addr_a(read_addr_a),\n    .read_addr_b(read_addr_b), .result_valid(result_valid), .result(result),\n    .zero(zero), .negative(negative), .carry(carry), .overflow(overflow)\n  );\n\n  always #5 clk = ~clk;\n\n  task write_register;\n    input [2:0] addr;\n    input [31:0] data;\n    begin\n      write_en = 1;\n      write_addr = addr;\n      write_data = data;\n      @(negedge clk);\n      write_en = 0;\n    end\n  endtask\n\n  task check_op;\n    input [3:0] opcode;\n    input [31:0] expected;\n    input [3:0] flags;\n    begin\n      op = opcode;\n      op_valid = 1;\n      @(negedge clk);\n      op_valid = 0;\n      if (result_valid !== 1'b0) $fatal(1, \"ALU result arrived too early\");\n      @(negedge clk);\n      if (result_valid !== 1'b1 || result !== expected || {zero, negative, carry, overflow} !== flags)\n        $fatal(1, \"ALU opcode %0d result %h flags %b, expected %h / %b\",\n               opcode, result, {zero, negative, carry, overflow}, expected, flags);\n      @(negedge clk);\n      if (result_valid !== 1'b0) $fatal(1, \"ALU result valid did not clear\");\n    end\n  endtask\n\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_alu_regfile);\n    repeat (2) @(negedge clk);\n    if (result_valid !== 1'b0 || result !== 32'd0) $fatal(1, \"ALU reset state\");\n    rst_n = 1;\n    write_register(3'd1, 32'h7fffffff);\n    write_register(3'd2, 32'd1);\n    check_op(4'd0, 32'h80000000, 4'b0101);\n    check_op(4'd1, 32'h7ffffffe, 4'b0010);\n    check_op(4'd4, 32'h7ffffffe, 4'b0000);\n    write_register(3'd2, 32'd0);\n    check_op(4'd2, 32'd0, 4'b1000);\n    $display(\"PASS: ALU register writes, pipelined operations and flags\");\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "alu32.v\nregfile8x32.v\nalu_regfile_top.v\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "comb_alu_no_clock",
    "name": "无时钟 8 位组合 ALU",
    "description": "纯组合八操作 ALU，提供零值、进位与有符号溢出标志。",
    "category": "no_clock",
    "difficulty": "beginner",
    "tags": [
      "组合逻辑",
      "ALU"
    ],
    "designName": "comb_alu_no_clock",
    "topModule": "comb_alu_no_clock",
    "clockPort": null,
    "frequencyMhz": null,
    "noClock": true,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [
      "floorplan.core_util=0.35"
    ],
    "defaultWorkspace": {
      "workspaceId": "ws_comb_alu"
    },
    "files": [
      {
        "path": "rtl/comb_alu_no_clock.v",
        "content": "module comb_alu_no_clock (\n    input wire [7:0] a, b,\n    input wire [2:0] opcode,\n    output reg [7:0] y,\n    output wire zero,\n    output reg carry, overflow\n);\n    assign zero = (y == 8'd0);\n    always @* begin\n        carry = 1'b0;\n        overflow = 1'b0;\n        case (opcode)\n            3'd0: begin\n                {carry, y} = {1'b0, a} + {1'b0, b};\n                overflow = (a[7] == b[7]) && (a[7] != y[7]);\n            end\n            3'd1: begin\n                // For subtraction carry denotes borrow.\n                {carry, y} = {1'b0, a} - {1'b0, b};\n                overflow = (a[7] != b[7]) && (a[7] != y[7]);\n            end\n            3'd2: y = a & b;\n            3'd3: y = a | b;\n            3'd4: y = a ^ b;\n            3'd5: y = a << b[2:0];\n            3'd6: y = a >> b[2:0];\n            3'd7: y = {7'd0, $signed(a) < $signed(b)};\n        endcase\n    end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_comb_alu_no_clock.v",
        "content": "module tb_comb_alu_no_clock;\n    reg [7:0] a, b;\n    reg [2:0] opcode;\n    wire [7:0] y;\n    wire zero, carry, overflow;\n    comb_alu_no_clock dut(a, b, opcode, y, zero, carry, overflow);\n\n    task check;\n        input [2:0] op;\n        input [7:0] left, right, result;\n        input c, v;\n        begin\n            opcode = op; a = left; b = right; #1;\n            if ({y, zero, carry, overflow} !== {result, (result == 8'd0), c, v})\n                $fatal(1, \"opcode %d operands %h %h result %h flags %b%b%b\", op, a, b, y, zero, carry, overflow);\n        end\n    endtask\n    initial begin\n        $dumpfile(\"dump.vcd\");\n        $dumpvars(0, tb_comb_alu_no_clock);\n        check(0, 255, 1, 0, 1, 0);\n        check(0, 127, 1, 128, 0, 1);\n        check(1, 0, 1, 255, 1, 0);\n        check(1, 128, 1, 127, 0, 1);\n        check(2, 15, 240, 0, 0, 0);\n        check(3, 15, 240, 255, 0, 0);\n        check(4, 170, 15, 165, 0, 0);\n        check(5, 5, 2, 20, 0, 0);\n        check(6, 128, 7, 1, 0, 0);\n        check(7, 255, 1, 1, 0, 0);\n        check(7, 1, 255, 0, 0, 0);\n        $display(\"PASS: comb_alu_no_clock\");\n        $finish;\n    end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "comb_alu_no_clock.v\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "mpc66_tiny_soc",
    "name": "MPC66 可编程微型 SoC",
    "description": "四组寄存器、ALU、定时器与 PWM 输出，支持可配置 GPIO 驱动。",
    "category": "mpc66",
    "difficulty": "advanced",
    "tags": [
      "MPC66",
      "SoC",
      "PWM"
    ],
    "designName": "mpc66_tiny_soc",
    "topModule": "mpc66_tiny_soc",
    "clockPort": "clock",
    "frequencyMhz": 50,
    "noClock": false,
    "mpcContractVersion": "mpc66_v1",
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [
      "floorplan.core_util=0.35"
    ],
    "defaultWorkspace": {
      "workspaceId": "ws_mpc66_soc"
    },
    "files": [
      {
        "path": "rtl/mpc66_tiny_soc.v",
        "content": "module mpc66_tiny_soc (\n    input wire clock,\n    input wire reset,\n    input wire [65:0] io_in,\n    output wire [65:0] io_out,\n    output wire [65:0] io_oe\n);\n    // Input bus: immediate [7:0], destination [9:8], source [11:10],\n    // command [14:12], synchronous command strobe [15].\n    wire [7:0] imm = io_in[7:0];\n    wire [1:0] dst = io_in[9:8];\n    wire [1:0] src = io_in[11:10];\n    wire [49:0] unused_inputs = io_in[65:16];\n    reg [7:0] regs [0:3];\n    reg [7:0] count, period, duty, gpio_oe;\n    integer i;\n    always @(posedge clock) begin\n        if (reset) begin\n            for (i = 0; i < 4; i = i + 1) regs[i] <= 8'd0;\n            count <= 8'd0;\n            period <= 8'hff;\n            duty <= 8'd0;\n            gpio_oe <= 8'd0;\n        end else begin\n            count <= count >= period ? 8'd0 : count + 8'd1;\n            if (io_in[15]) begin\n                case (io_in[14:12])\n                    3'd0: regs[dst] <= imm;\n                    3'd1: regs[dst] <= regs[dst] + regs[src];\n                    3'd2: regs[dst] <= regs[dst] - regs[src];\n                    3'd3: regs[dst] <= regs[dst] ^ regs[src];\n                    3'd4: regs[dst] <= regs[dst] & regs[src];\n                    3'd5: begin period <= imm; count <= 8'd0; end\n                    3'd6: duty <= imm;\n                    3'd7: gpio_oe <= imm;\n                endcase\n            end\n        end\n    end\n    // Readback and PWM occupy dedicated pins above the command inputs.\n    assign io_out = {33'd0, (count < duty), count, regs[dst], 16'd0};\n    assign io_oe = {33'd0, 9'h1ff, gpio_oe, 16'd0};\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_mpc66_tiny_soc.v",
        "content": "module tb_mpc66_tiny_soc;\n    reg clock = 0, reset = 1;\n    reg [65:0] io_in = 0;\n    wire [65:0] io_out, io_oe;\n    mpc66_tiny_soc dut(clock, reset, io_in, io_out, io_oe);\n    always #5 clock = ~clock;\n    task command;\n        input [2:0] op;\n        input [1:0] dst, src;\n        input [7:0] data;\n        begin\n            @(negedge clock);\n            io_in[15:0] = {1'b1, op, src, dst, data};\n            @(posedge clock); #1;\n            io_in[15] = 0;\n        end\n    endtask\n    task result;\n        input [7:0] expected;\n        if (io_out[23:16] !== expected) $fatal(1, \"Read %h expected %h\", io_out[23:16], expected);\n    endtask\n    initial begin\n        $dumpfile(\"dump.vcd\");\n        $dumpvars(0, tb_mpc66_tiny_soc);\n        @(posedge clock); #1;\n        if (io_out !== 0 || io_oe !== {33'd0, 9'h1ff, 24'd0}) $fatal(1, \"reset\");\n        reset = 0;\n        command(0, 1, 0, 9); result(9);\n        command(0, 3, 0, 5); result(5);\n        command(1, 1, 3, 0); result(14);\n        command(2, 1, 3, 0); result(9);\n        command(3, 1, 3, 0); result(12);\n        command(4, 1, 3, 0); result(4);\n        command(7, 0, 0, 8'ha5);\n        if (io_oe !== {33'd0, 9'h1ff, 8'ha5, 16'd0}) $fatal(1, \"GPIO enables\");\n        command(6, 0, 0, 2);\n        command(5, 0, 0, 3);\n        if (io_out[32:24] !== 9'h100) $fatal(1, \"PWM start\");\n        repeat (2) @(posedge clock); #1;\n        if (io_out[32:24] !== 9'd2) $fatal(1, \"PWM falling edge\");\n        repeat (2) @(posedge clock); #1;\n        if (io_out[32:24] !== 9'h100) $fatal(1, \"PWM reload\");\n        $display(\"PASS: mpc66_tiny_soc\");\n        $finish;\n    end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "mpc66_tiny_soc.v\n",
        "kind": "aux"
      },
      {
        "path": "macro.json",
        "content": "{\n  \"describe\": \"四组寄存器、ALU、定时器与 PWM 输出，支持可配置 GPIO 驱动。\",\n  \"interface\": \"mpc66-v1\",\n  \"top\": \"mpc66_tiny_soc\",\n  \"rtl\": {\n    \"sources\": [\n      \"rtl/mpc66_tiny_soc.v\"\n    ]\n  }\n}\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "dual_pll_ctrl",
    "name": "Dual PLL 硬核摆宏示范",
    "description": "含两个 ICS55 PLL_TOP (200×120 μm) 真实硬核 Macro 的双 PLL 时钟控制示范设计，支持交互式手动摆宏与 ECC 或 PlaceOpt 自动摆宏全流程验证",
    "category": "macro",
    "difficulty": "advanced",
    "tags": [
      "PLL_TOP",
      "手动摆宏"
    ],
    "designName": "dual_pll_ctrl",
    "topModule": "dual_pll_ctrl",
    "clockPort": "refclk",
    "frequencyMhz": 40,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "sta",
      "power_analysis",
      "emir"
    ],
    "params": [
      "pdk.lefs=[\"IP/STD_cell/ICsprout55_SC9T_BASIC_SVT/lef/ICsprout55_9TSVT_basic.lef\",\"IP/STD_cell/ICsprout55_SC9T_BASIC_LVT/lef/ICsprout55_9TLVT_basic.lef\",\"IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/lef/ICsprout55_9THVT_basic.lef\",\"IP/PLL/ics55_ecos_pll/lef/PLL_TOP.lef\"]",
      "pdk.libs=[\"IP/STD_cell/ICsprout55_SC9T_BASIC_SVT/liberty/ICsprout55_9TSVT_ss_v1p08_125c_basic_nldm.lib\",\"IP/STD_cell/ICsprout55_SC9T_BASIC_LVT/liberty/ICsprout55_9TLVT_ss_v1p08_125c_basic_nldm.lib\",\"IP/STD_cell/ICsprout55_SC9T_BASIC_HVT/liberty/ICsprout55_9THVT_ss_v1p08_125c_basic_nldm.lib\",\"IP/PLL/ics55_ecos_pll/lib/PLL_TOP_max.lib\"]"
    ],
    "defaultWorkspace": {
      "workspaceId": "ws_pll",
      "from": "synthesis",
      "to": "rcx",
      "sets": [
        "floorplan.core_util=0.18",
        "floorplan.core_margin=[20, 20]",
        "macro.manual_placement=true"
      ]
    },
    "files": [
      {
        "path": "rtl/pll_top_bb.v",
        "content": "(* blackbox *)\nmodule PLL_TOP (\n  inout        AVDD,\n  inout        AVSS,\n  inout        DVDD,\n  inout        DVSS,\n  inout        DVDD_DRV,\n  inout        DVSS_DRV,\n  input        EN,\n  input  [7:0] N,\n  input        REFCLK,\n  input        BP,\n  input  [1:0] OD,\n  input        SELECT,\n  output       CKOUT1,\n  output       CKOUT2,\n  output       CKTST\n);\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "rtl/dual_pll_ctrl.v",
        "content": "module dual_pll_ctrl (\n  input  wire        refclk,\n  input  wire        rst_n,\n  input  wire        en_sys,\n  input  wire        en_io,\n  input  wire        bypass,\n  input  wire        select_div,\n  input  wire [7:0]  div_n,\n  input  wire [1:0]  out_div,\n  output reg  [7:0]  status_cnt,\n  output wire        sys_clk_out,\n  output wire        io_clk_out,\n  output wire        test_clk_out\n);\n  reg        en_sys_q;\n  reg        en_io_q;\n  reg        bypass_q;\n  reg        select_q;\n  reg [7:0]  div_n_q;\n  reg [1:0]  out_div_q;\n  wire       pll0_ck2;\n  wire       pll0_tst;\n  wire       pll1_ck2;\n  wire       pll1_tst;\n\n  always @(posedge refclk or negedge rst_n) begin\n    if (!rst_n) begin\n      en_sys_q   <= 1'b0;\n      en_io_q    <= 1'b0;\n      bypass_q   <= 1'b1;\n      select_q   <= 1'b0;\n      div_n_q    <= 8'd24;\n      out_div_q  <= 2'd0;\n      status_cnt <= 8'd0;\n    end else begin\n      en_sys_q   <= en_sys;\n      en_io_q    <= en_io;\n      bypass_q   <= bypass;\n      select_q   <= select_div;\n      div_n_q    <= div_n;\n      out_div_q  <= out_div;\n      status_cnt <= status_cnt + 8'd1;\n    end\n  end\n\n  PLL_TOP u_pll_sys (\n    .EN     (en_sys_q),\n    .N      (div_n_q),\n    .REFCLK (refclk),\n    .BP     (bypass_q),\n    .OD     (out_div_q),\n    .SELECT (select_q),\n    .CKOUT1 (sys_clk_out),\n    .CKOUT2 (pll0_ck2),\n    .CKTST  (pll0_tst)\n  );\n\n  PLL_TOP u_pll_io (\n    .EN     (en_io_q),\n    .N      (div_n_q ^ 8'h55),\n    .REFCLK (refclk),\n    .BP     (bypass_q),\n    .OD     (out_div_q),\n    .SELECT (~select_q),\n    .CKOUT1 (io_clk_out),\n    .CKOUT2 (pll1_ck2),\n    .CKTST  (pll1_tst)\n  );\n\n  assign test_clk_out = pll0_tst ^ pll1_tst ^ pll0_ck2 ^ pll1_ck2;\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_dual_pll_ctrl.v",
        "content": "`timescale 1ns/1ps\n\nmodule tb_dual_pll_ctrl;\n  reg refclk = 0;\n  reg rst_n = 0;\n  reg en_sys = 0, en_io = 0, bypass = 0, select_div = 0;\n  reg [7:0] div_n = 0;\n  reg [1:0] out_div = 0;\n  wire [7:0] status_cnt;\n  wire sys_clk_out, io_clk_out, test_clk_out;\n\n  dual_pll_ctrl dut (\n    .refclk(refclk), .rst_n(rst_n), .en_sys(en_sys), .en_io(en_io),\n    .bypass(bypass), .select_div(select_div), .div_n(div_n), .out_div(out_div),\n    .status_cnt(status_cnt), .sys_clk_out(sys_clk_out), .io_clk_out(io_clk_out),\n    .test_clk_out(test_clk_out)\n  );\n\n  always #5 refclk = ~refclk;\n\n  task check_controls;\n    input sys_en, io_en, bp, sel;\n    input [7:0] n;\n    input [1:0] od;\n    begin\n      if ({dut.u_pll_sys.EN, dut.u_pll_sys.BP, dut.u_pll_sys.SELECT, dut.u_pll_sys.N, dut.u_pll_sys.OD}\n          !== {sys_en, bp, sel, n, od})\n        $fatal(1, \"Incorrect system PLL controls\");\n      if ({dut.u_pll_io.EN, dut.u_pll_io.BP, dut.u_pll_io.SELECT, dut.u_pll_io.N, dut.u_pll_io.OD}\n          !== {io_en, bp, ~sel, (n ^ 8'h55), od})\n        $fatal(1, \"Incorrect I/O PLL controls\");\n    end\n  endtask\n\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_dual_pll_ctrl);\n    repeat (2) @(negedge refclk);\n    check_controls(0, 0, 1, 0, 8'd24, 2'd0);\n    if (status_cnt !== 8'd0) $fatal(1, \"Status counter did not reset\");\n\n    rst_n = 1;\n    en_sys = 1;\n    select_div = 1;\n    div_n = 8'd31;\n    out_div = 2'd2;\n    @(negedge refclk);\n    check_controls(1, 0, 0, 1, 8'd31, 2'd2);\n\n    en_sys = 0;\n    en_io = 1;\n    bypass = 1;\n    select_div = 0;\n    div_n = 8'd12;\n    out_div = 2'd3;\n    @(negedge refclk);\n    check_controls(0, 1, 1, 0, 8'd12, 2'd3);\n    if (status_cnt !== 8'd2) $fatal(1, \"Status counter missed a reference clock edge\");\n\n    // Drive the black-box outputs to verify routing and the test XOR.\n    force dut.u_pll_sys.CKOUT1 = 1'b1;\n    force dut.u_pll_io.CKOUT1 = 1'b0;\n    force dut.u_pll_sys.CKOUT2 = 1'b0;\n    force dut.u_pll_io.CKOUT2 = 1'b1;\n    force dut.u_pll_sys.CKTST = 1'b0;\n    force dut.u_pll_io.CKTST = 1'b0;\n    #1;\n    if ({sys_clk_out, io_clk_out, test_clk_out} !== 3'b101) $fatal(1, \"PLL output routing\");\n    force dut.u_pll_io.CKTST = 1'b1;\n    #1;\n    if (test_clk_out !== 1'b0) $fatal(1, \"PLL test clock XOR\");\n    $display(\"PASS: dual_pll_ctrl reset, counter, PLL controls and routing\");\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "pll_top_bb.v\ndual_pll_ctrl.v\n",
        "kind": "aux"
      }
    ]
  }
]

// prettier-ignore
export const COURSE_LAB_TEMPLATES: readonly BuiltinDemoTemplate[] = [
  {
    "id": "uart_tx_lab",
    "name": "UART 发送实验 · 8N1",
    "rubric": [
      "运行自检并观察 A5 和 3C",
      "修改分频并定位首个错误周期",
      "恢复每位 4 周期并复测"
    ],
    "description": "对照两帧波形，验证起始位、位宽和停止位。",
    "category": "starter",
    "difficulty": "beginner",
    "tags": [
      "课程实验",
      "UART",
      "自检"
    ],
    "designName": "uart_tx_lab",
    "topModule": "uart_tx_lab",
    "clockPort": "clk",
    "frequencyMhz": 50,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [],
    "defaultWorkspace": {
      "workspaceId": "ws_uart_tx_lab",
      "from": "synthesis",
      "to": "synthesis",
      "sets": [
        "floorplan.core_util=0.55"
      ]
    },
    "files": [
      {
        "path": "rtl/uart_tx_lab.v",
        "content": "// SPDX-License-Identifier: MIT\n// One start bit, eight data bits (LSB first), one stop bit.\nmodule uart_tx_lab (\n  input clk, reset, start,\n  input [7:0] data,\n  output wire tx, busy\n);\n  localparam CLKS_PER_BIT = 4;\n  reg [9:0] frame;\n  reg [3:0] bits_left;\n  reg [7:0] ticks;\n  assign busy = bits_left != 0;\n  assign tx = busy ? frame[0] : 1'b1;\n\n  always @(posedge clk) begin\n    if (reset) begin\n      bits_left <= 0;\n      ticks <= 0;\n      frame <= 0;\n    end else if (!busy && start) begin\n      frame <= {1'b1, data, 1'b0};\n      bits_left <= 10;\n      ticks <= 0;\n    end else if (busy) begin\n      if (ticks == CLKS_PER_BIT - 1) begin\n        frame <= {1'b1, frame[9:1]};\n        bits_left <= bits_left - 1'b1;\n        ticks <= 0;\n      end else ticks <= ticks + 1'b1;\n    end\n  end\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_uart_tx_lab.v",
        "content": "// SPDX-License-Identifier: MIT\n`timescale 1ns/1ns\nmodule tb_uart_tx_lab;\n  reg clk = 0, reset = 1, start = 0;\n  reg [7:0] data;\n  reg [9:0] expected;\n  wire tx, busy;\n  integer i, j, cycle;\n  uart_tx_lab dut(clk, reset, start, data, tx, busy);\n  always #10 clk = !clk;\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(1, tb_uart_tx_lab);\n    @(negedge clk);\n    reset = 0;\n    cycle = 0;\n    for (j = 0; j < 2; j = j + 1) begin\n      data = j ? 8'h3c : 8'ha5;\n      expected = {1'b1, data, 1'b0};\n      start = 1;\n      for (i = 0; i < 40; i = i + 1) begin\n        @(negedge clk);\n        start = 0;\n        cycle = cycle + 1;\n        if (busy !== 1 || tx !== expected[i/4])\n          $fatal(1, \"MISMATCH cycle=%0d\", cycle);\n        $display(\"SAMPLE %b\", tx);\n      end\n      @(negedge clk);\n      cycle = cycle + 1;\n      if (tx !== 1 || busy !== 0) $fatal(1, \"MISMATCH cycle=%0d\", cycle);\n    end\n    $display(\"PASS uart_tx_lab\");\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "uart_tx_lab.v\n",
        "kind": "aux"
      }
    ]
  },
  {
    "id": "ysyx_util_rescue_lab",
    "name": "YSYX 利用率救援实验",
    "rubric": [
      "以 0.78 运行至 CTS",
      "检查 PlaceOpt 利用率和日志",
      "从 pre_floorplan 派生 0.55，保持时钟并比较面积"
    ],
    "description": "用双读寄存器堆练习高密度布局。溢出取决于工具版本和映射结果。",
    "category": "starter",
    "difficulty": "advanced",
    "tags": [
      "课程实验",
      "YSYX",
      "利用率救援"
    ],
    "designName": "ysyx_util_rescue_lab",
    "topModule": "ysyx_util_rescue_lab",
    "clockPort": "clk",
    "frequencyMhz": 50,
    "noClock": false,
    "mpcContractVersion": null,
    "flowPreset": "rtl2gds",
    "skipSteps": [
      "emir"
    ],
    "params": [],
    "defaultWorkspace": {
      "workspaceId": "ws_ysyx_util_rescue_lab",
      "from": "synthesis",
      "to": "cts",
      "sets": [
        "floorplan.core_util=0.78"
      ]
    },
    "files": [
      {
        "path": "rtl/ysyx_util_rescue_lab.v",
        "content": "// SPDX-License-Identifier: MIT\n// CPU-style dual-read register file and forwarding path, no SRAM macros.\nmodule ysyx_util_rescue_lab (\n  input clk, write_enable,\n  input [4:0] rd, rs1, rs2,\n  input [31:0] write_data,\n  output [31:0] sum, difference\n);\n  reg [31:0] registers [1:31];\n  always @(posedge clk)\n    if (write_enable && rd != 0) registers[rd] <= write_data;\n\n  wire [31:0] a = rs1 == 0 ? 0 :\n    (write_enable && rd == rs1 ? write_data : registers[rs1]);\n  wire [31:0] b = rs2 == 0 ? 0 :\n    (write_enable && rd == rs2 ? write_data : registers[rs2]);\n  assign sum = a + b;\n  assign difference = a - b;\nendmodule\n",
        "kind": "rtl"
      },
      {
        "path": "tb_ysyx_util_rescue_lab.v",
        "content": "// SPDX-License-Identifier: MIT\n`timescale 1ns/1ns\nmodule tb_ysyx_util_rescue_lab;\n  reg clk = 0, we = 1;\n  reg [4:0] rd = 1;\n  reg [31:0] data = 42;\n  wire [31:0] sum, difference;\n  ysyx_util_rescue_lab dut(clk, we, rd, 5'd1, 5'd2, data, sum, difference);\n  always #10 clk = !clk;\n  initial begin\n    $dumpfile(\"dump.vcd\");\n    $dumpvars(0, tb_ysyx_util_rescue_lab);\n    @(negedge clk);\n    rd = 2;\n    data = 7;\n    #1;\n    if (sum !== 49 || difference !== 35) $fatal(1, \"forwarding failed\");\n    @(negedge clk);\n    we = 0;\n    data = 0;\n    #1;\n    if (sum !== 49 || difference !== 35) $fatal(1, \"register read failed\");\n    $display(\"PASS: register file\");\n    $finish;\n  end\nendmodule\n",
        "kind": "testbench"
      },
      {
        "path": "filelist.f",
        "content": "ysyx_util_rescue_lab.v\n",
        "kind": "aux"
      }
    ]
  }
]

export function getBuiltinDemoTemplate(id: string) {
  return BUILTIN_DEMO_TEMPLATES.find((template) => template.id === id)
}

export function filterBuiltinDemoTemplates(
  category: 'all' | DemoTemplateCategory = 'all',
) {
  return category === 'all'
    ? BUILTIN_DEMO_TEMPLATES
    : BUILTIN_DEMO_TEMPLATES.filter((template) => template.category === category)
}

export function summarizeDemoTemplateSpecs(template: BuiltinDemoTemplate): string[] {
  const badges: string[] = []
  if (template.noClock) badges.push('无时钟')
  else if (template.frequencyMhz !== null) badges.push(template.frequencyMhz + ' MHz')
  if (template.mpcContractVersion === 'mpc66_v1') badges.push('MPC66 五端口')
  if (template.category === 'macro') badges.push('含硬核 Macro')
  const rtlCount = template.files.filter((file) => file.kind === 'rtl').length
  badges.push(rtlCount + ' 个 RTL 文件')
  return badges
}
