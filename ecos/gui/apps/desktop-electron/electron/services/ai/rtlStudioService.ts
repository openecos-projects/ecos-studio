import { designFiles, type PpaPreflight } from './ppaPreflight'
import { inferRtlStructure, buildPhasedIntakeReport } from '@ecos/ai-core/intake'
import { checkMpc66PortContract } from '@ecos/ai-core/rtl-studio'
import type {
  DesktopRtlStudioDraft,
  DesktopRtlStudioGenerateRequest,
  DesktopRtlStudioSimulateRequest,
  DesktopRtlFile,
} from '@ecos-studio/shared'
import type { AiProviderGateway } from './aiProviderGateway'
import { validateDraft } from './draftFiles'
import { checkSimulationSource, runIsolatedSimulation } from './simulationSandbox'
import { verifyRtl } from './rtlChecks'
import { offlineTemplate } from './rtlTemplates'

export { applyDraftTransactionally } from './draftFiles'
export { runIsolatedSimulation } from './simulationSandbox'

function isDraft(v: unknown): v is DesktopRtlStudioSimulateRequest {
  if (!v || typeof v !== 'object') return false
  validateDraft(v as DesktopRtlStudioSimulateRequest)
  return true
}
function contentOnly({
  files,
  topModule,
  testbench,
  testbenchTop,
}: DesktopRtlStudioSimulateRequest) {
  const file = ({ path, content }: DesktopRtlFile) => ({ path, content })
  return { files: files.map(file), topModule, testbench: file(testbench), testbenchTop }
}
export class DesktopRtlStudioService {
  constructor(
    private readonly provider?: AiProviderGateway,
    private readonly assess?: PpaPreflight,
  ) {}
  async generateDraft(
    input: DesktopRtlStudioGenerateRequest,
  ): Promise<DesktopRtlStudioDraft> {
    if (
      (input.ppaPreflight !== undefined && typeof input.ppaPreflight !== 'boolean') ||
      !['generate', 'refine'].includes(input.mode) ||
      !['auto', 'clocked', 'no_clock'].includes(input.clockMode) ||
      !['generic', 'mpc66_v1'].includes(input.targetContract)
    )
      throw Error('Invalid generation request')
    const previous = input.mode === 'refine' ? input.draft : undefined
    if (input.mode === 'refine' && !isDraft(previous))
      throw Error('Expected a draft to refine')
    let draft: DesktopRtlStudioSimulateRequest
    if (input.source === 'offline-template') {
      if (previous) draft = previous
      else if (input.template) draft = offlineTemplate(input.template)
      else throw Error('Missing offline template')
    } else if (
      input.source === 'llm' &&
      this.provider &&
      typeof input.prompt === 'string' &&
      input.prompt.trim() &&
      input.prompt.length <= 16384
    ) {
      const prompt = `Generate synthesizable Verilog and a self-checking testbench. Return JSON only:
{"topModule":"top","files":[{"path":"rtl/top.v","content":"..."}],"testbenchTop":"tb","testbench":{"path":"tb/tb.v","content":"..."}}
Use only inline RTL. No file I/O, includes or system commands. Use $fatal on failure and $display("PASS") then $finish on success.
Mode: ${input.mode}. Clock: ${input.clockMode}. Contract: ${input.targetContract}.
${input.targetContract === 'mpc66_v1' ? 'Exactly input clock, reset, input [65:0] io_in, output [65:0] io_out, io_oe.' : ''}
${previous ? JSON.stringify(contentOnly(previous)) : ''}
${input.prompt}`
      draft = await this.provider.structured(prompt, isDraft)
    } else throw Error('Invalid RTL source or missing model')
    validateDraft(draft)
    for (const f of [...draft.files, draft.testbench]) checkSimulationSource(f.content)
    const report = buildPhasedIntakeReport({
      files: draft.files,
      topModule: draft.topModule,
      mpcContract: 'generic',
    })
    if (report.structure.state !== 'pass') throw Error('Missing RTL top module')
    if (!inferRtlStructure([draft.testbench]).modules.includes(draft.testbenchTop))
      throw Error('Missing testbench top module')
    const ports = report.structure
    if (
      (input.targetContract === 'mpc66_v1' &&
        !checkMpc66PortContract(draft.files, draft.topModule).passed) ||
      (input.clockMode === 'clocked' && ports.noClockRecommended) ||
      (input.clockMode === 'no_clock' && !ports.noClockRecommended)
    )
      throw Error('RTL does not match clock mode or target contract')
    const [fastcheck, simulation] = await Promise.all([
      verifyRtl(draft.files, draft.topModule),
      runIsolatedSimulation(draft),
    ])
    return {
      ...(this.assess &&
        input.ppaPreflight !== false && {
          ppa: await this.assess({
            files: designFiles(draft.files),
            topModule: draft.topModule,
            targetProfile: input.targetContract === 'generic' ? 'free' : 'mpc-frame',
            clockPort: ports.noClockRecommended
              ? undefined
              : (ports.clockPort ?? undefined),
            noClock: ports.noClockRecommended,
            targetFrequencyMhz: input.targetFrequencyMhz,
          }),
        }),
      ...contentOnly(draft),
      source: input.source,
      designability: report.designability.findings,
      fastcheck,
      simulation,
    }
  }
}
