import { RTL_STUDIO_OFFLINE_TEMPLATES } from '@ecos/ai-core/rtl-studio'
import type {
  DesktopRtlTemplate,
  DesktopRtlStudioSimulateRequest,
} from '@ecos-studio/shared'

export function offlineTemplate(
  topModule: DesktopRtlTemplate,
): DesktopRtlStudioSimulateRequest {
  // v0.3 ships three offline designs. Preserve Track B's fourth, desktop-only PWM.
  if (topModule !== 'pwm_generator_8bit') {
    const template =
      Object.hasOwn(RTL_STUDIO_OFFLINE_TEMPLATES, topModule) &&
      RTL_STUDIO_OFFLINE_TEMPLATES[topModule]
    if (!template) throw Error('Unknown RTL template')
    const testbench = template.files.find((f) => f.kind === 'testbench')!
    return {
      topModule,
      testbenchTop: 'tb_' + topModule,
      files: template.files
        .filter((f) => f.kind === 'rtl')
        .map(({ path, content }) => ({ path, content })),
      testbench: { path: testbench.path, content: testbench.content },
    }
  }
  const rtl = `input wire clk, input wire rst_n, input wire en, input wire [7:0] duty,
    output wire pwm_out, output wire period_tick);
  reg [7:0] phase;
  always @(posedge clk) begin
    if (!rst_n || !en) phase <= 8'd0;
    else phase <= phase + 8'd1;
  end
  assign pwm_out = rst_n && en && phase < duty;
  assign period_tick = rst_n && en && &phase;`
  const test = `reg clk = 0, rst_n = 0;
  always #5 clk = ~clk;
  wire pwm, tick;
  pwm_generator_8bit dut(clk, rst_n, 1'b1, 8'd64, pwm, tick);
  integer i;
  initial begin
    @(negedge clk);
    rst_n = 1;
    for (i = 0; i < 512; i = i + 1) begin
      #1;
      if (pwm !== (i[7:0] < 8'd64) || tick !== (&i[7:0])) $fatal(1, "PWM mismatch");
      @(negedge clk);
    end`
  const testbenchTop = topModule + '_tb'
  return {
    topModule,
    testbenchTop,
    files: [
      {
        path: 'rtl/' + topModule + '.v',
        content: `module ${topModule}(${rtl}
endmodule
`,
      },
    ],
    testbench: {
      path: 'tb/' + testbenchTop + '.v',
      content: `module ${testbenchTop};
  ${test}
    $display("PASS");
    $finish;
  end
endmodule
`,
    },
  }
}
