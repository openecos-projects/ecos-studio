import { isVerilogIdentifier } from './verilogIdentifier.ts'

export type DesignTemplateId = 'gcd' | 'uart_tx' | 'alu_regfile'

export interface DesignTemplateFile {
  readonly relativePath: string
  readonly content: string
}

export interface DesignTemplate {
  readonly id: DesignTemplateId
  readonly name: string
  readonly topModule: string
  readonly frequencyMhz: number
  readonly clockPort: string
  readonly files: readonly DesignTemplateFile[]
}

const gcdVerilog = `module gcd (
    input  wire        clk,
    input  wire        rst,
    input  wire        req_valid,
    output wire        req_ready,
    input  wire [15:0] req_a,
    input  wire [15:0] req_b,
    output reg         resp_valid,
    output reg  [15:0] resp_gcd
);
    reg        busy;
    reg [15:0] a, b;

    // Accept requests when idle. The result is valid for one cycle.
    assign req_ready = !busy;

    always @(posedge clk) begin
        if (rst) begin
            busy       <= 1'b0;
            a          <= 16'd0;
            b          <= 16'd0;
            resp_valid <= 1'b0;
            resp_gcd   <= 16'd0;
        end else begin
            resp_valid <= 1'b0;
            if (!busy) begin
                if (req_valid) begin
                    a    <= req_a;
                    b    <= req_b;
                    busy <= 1'b1;
                end
            end else if (a == 16'd0 || b == 16'd0 || a == b) begin
                resp_gcd   <= (a == 16'd0) ? b : a;
                resp_valid <= 1'b1;
                busy       <= 1'b0;
            end else if (a > b) begin
                a <= a - b;
            end else begin
                b <= b - a;
            end
        end
    end
endmodule
`

const uartVerilog = `module uart_tx #(
    parameter integer CLOCK_HZ  = 100000000,
    parameter integer BAUD_RATE = 115200
) (
    input  wire       clk,
    input  wire       rst,
    input  wire       tx_valid,
    input  wire [7:0] tx_data,
    output reg        busy,
    output wire       tx_out
);
    // Use the nearest integer divisor, with at least one clock per bit.
    localparam integer DIVISOR = (CLOCK_HZ + BAUD_RATE / 2) / BAUD_RATE;
    localparam integer CLKS_PER_BIT = (DIVISOR < 1) ? 1 : DIVISOR;
    reg [31:0] baud_count;
    reg [8:0]  shift;
    reg [3:0]  bits_left;

    assign tx_out = shift[0];

    // Accept tx_data only while idle. Send start, eight LSB-first bits, and stop.
    always @(posedge clk) begin
        if (rst) begin
            busy       <= 1'b0;
            baud_count <= 32'd0;
            shift      <= 9'h1ff;
            bits_left  <= 4'd0;
        end else if (!busy) begin
            if (tx_valid) begin
                busy       <= 1'b1;
                baud_count <= CLKS_PER_BIT - 1;
                shift      <= {tx_data, 1'b0};
                bits_left  <= 4'd10;
            end
        end else if (baud_count == 32'd0) begin
            shift      <= {1'b1, shift[8:1]};
            baud_count <= CLKS_PER_BIT - 1;
            bits_left  <= bits_left - 1'b1;
            if (bits_left == 4'd1)
                busy <= 1'b0;
        end else begin
            baud_count <= baud_count - 1'b1;
        end
    end
endmodule
`

const aluVerilog = `module alu_regfile (
    input  wire        clk,
    input  wire        rst,
    input  wire        write_en,
    input  wire [1:0]  write_addr,
    input  wire [15:0] write_data,
    input  wire [1:0]  src_a,
    input  wire [1:0]  src_b,
    input  wire [2:0]  op,
    output reg  [15:0] result,
    output reg         zero,
    output reg         carry
);
    reg  [15:0] regs [0:3];
    wire [15:0] a = regs[src_a];
    wire [15:0] b = regs[src_b];
    reg  [16:0] next_result;
    integer i;

    // Carry reports overflow for add, borrow for subtract, and the shifted-out bit.
    always @* begin
        case (op)
            3'd0: next_result = {1'b0, a} + {1'b0, b};
            3'd1: next_result = {1'b0, a} - {1'b0, b};
            3'd2: next_result = {1'b0, a & b};
            3'd3: next_result = {1'b0, a | b};
            3'd4: next_result = {1'b0, a ^ b};
            3'd5: next_result = {a, 1'b0};
            3'd6: next_result = {a[0], 1'b0, a[15:1]};
            3'd7: next_result = {1'b0, b};
            default: next_result = 17'd0;
        endcase
    end

    // A simultaneous register write takes effect for the following operation.
    always @(posedge clk) begin
        if (rst) begin
            for (i = 0; i < 4; i = i + 1)
                regs[i] <= 16'd0;
            result <= 16'd0;
            zero   <= 1'b1;
            carry  <= 1'b0;
        end else begin
            if (write_en)
                regs[write_addr] <= write_data;
            result <= next_result[15:0];
            zero   <= (next_result[15:0] == 16'd0);
            carry  <= next_result[16];
        end
    end
endmodule
`

function starter(
  id: DesignTemplateId,
  name: string,
  frequencyMhz: number,
  verilog: string,
): DesignTemplate {
  return {
    id,
    name,
    topModule: id,
    frequencyMhz,
    clockPort: 'clk',
    files: [
      { relativePath: `rtl/${id}.v`, content: verilog },
      {
        relativePath: 'constraints/design.sdc',
        content: `create_clock -name clk -period ${1000 / frequencyMhz} [get_ports {clk}]\n`,
      },
    ],
  }
}

export const BUILTIN_DESIGN_TEMPLATES: readonly DesignTemplate[] = [
  starter('gcd', 'GCD Accelerator', 100, gcdVerilog),
  starter('uart_tx', 'UART 8N1 Transmitter', 100, uartVerilog),
  starter('alu_regfile', '16-bit ALU & Register File', 125, aluVerilog),
]

export function getDesignTemplate(id: string): DesignTemplate | undefined {
  return BUILTIN_DESIGN_TEMPLATES.find((template) => template.id === id)
}

function declaresTopModule(source: string, topModule: string): boolean {
  const code = source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\r\n]*|"(?:\\.|[^"\\])*"/g, ' ')
  const declarations = code.matchAll(
    /(?:^|\s)module\s+([A-Za-z_][\w$]*)\s*(?:#\s*\([^;]*\)\s*)?(?:\([^;]*\)\s*)?;(?:(?!\bmodule\b)[\s\S])*?\bendmodule\b/g,
  )
  return Array.from(declarations).some((declaration) => declaration[1] === topModule)
}

function hasMatchingClock(
  sdc: string,
  clockPort: string,
  expectedPeriod: number,
): boolean {
  const commands = sdc.replace(/\\\r?\n/g, ' ').split(/[\r\n;]+/)
  for (const command of commands) {
    const clock = command
      .trim()
      .match(
        /^create_clock\s+(?:(-name\s+[\w$]+)\s+)?-period\s+([\d.eE+-]+)\s+(?:(-name\s+[\w$]+)\s+)?\[\s*get_ports\s+(?:\{([^}]+)\}|([^\s\]]+))\s*\]$/,
      )
    if (!clock) continue
    const [, leadingName, periodText, trailingName, bracedPort, barePort] = clock
    if ((leadingName && trailingName) || (bracedPort ?? barePort).trim() !== clockPort)
      continue
    const period = Number(periodText)
    if (
      Number.isFinite(period) &&
      period > 0 &&
      Math.abs(period / expectedPeriod - 1) <= 1e-6
    ) {
      return true
    }
  }
  return false
}

/** Checks the module and clock declarations in the built-in starter file format. */
export function validateDesignTemplate(template: DesignTemplate): boolean {
  const { topModule, clockPort, frequencyMhz, files } = template
  if (
    !isVerilogIdentifier(topModule) ||
    !isVerilogIdentifier(clockPort) ||
    !Number.isFinite(frequencyMhz) ||
    frequencyMhz <= 0
  )
    return false

  return (
    files.some(
      (file) =>
        file.relativePath.endsWith('.v') && declaresTopModule(file.content, topModule),
    ) &&
    files.some(
      (file) =>
        file.relativePath.endsWith('.sdc') &&
        hasMatchingClock(file.content, clockPort, 1000 / frequencyMhz),
    )
  )
}
