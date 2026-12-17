import { analyzeRtlDesignability, type DesignabilityFinding } from './designability.js'
import type { RtlStudioMpc66Check, RtlStudioTargetContract } from './rtlStudio.js'
import {
  checkMpc66Top,
  clockEdges,
  parseModulePorts,
  scanRtl,
  matchesMpc66Signature,
  type RtlSource,
} from './verilog.js'

function describeStructure(scan: ReturnType<typeof scanRtl>) {
  const { top, modules, designs, testbenchFiles, designFiles } = scan
  const ports = top ? parseModulePorts(top) : []
  const inputs = ports
    .filter((port) => port.direction === 'input')
    .map((port) => port.name)
  const edges = top ? clockEdges(top) : []
  const resetCandidates = inputs.filter((name) =>
    /(?:^|_)(?:rst|reset|areset|arst)(?:_?[nb]|_ni|_i|_l)?$/i.test(name),
  )
  const clockCandidates = inputs
    .filter(
      (name) =>
        !resetCandidates.includes(name) &&
        (edges.includes(name) || /(?:^|_)(?:clk|clock|aclk)(?:\d+|_.*)?$/i.test(name)),
    )
    .sort((a, b) => Number(edges.includes(b)) - Number(edges.includes(a)))
  return {
    modules: modules.map((mod) => mod.name),
    rtlFiles: designFiles.map((file) => file.path),
    testbenchFiles,
    topCandidates: designs.map((mod) => mod.name),
    recommendedTop: top?.name ?? null,
    clockCandidates,
    resetCandidates,
    clockPort: clockCandidates[0] ?? null,
    resetPort: resetCandidates[0] ?? null,
    noClockRecommended:
      !!top &&
      !clockCandidates.length &&
      !edges.length &&
      !/\b(?:always_ff|always_latch)\b/.test(top.bodyRaw),
    mpc66Detected: scan.validTop && matchesMpc66Signature(ports),
  }
}

export function inferRtlStructure(files: readonly RtlSource[]) {
  return describeStructure(scanRtl(files))
}

export interface AiIntakeStage {
  state: 'pass' | 'warn' | 'fail' | 'pending' | 'unavailable'
  summary: string
}

export interface AiPhasedIntakeReport {
  structure: AiIntakeStage & ReturnType<typeof inferRtlStructure>
  designability: AiIntakeStage & { findings: DesignabilityFinding[] }
  verification: AiIntakeStage
  mpc66Check: RtlStudioMpc66Check | null
}

export interface AiIntakeFastcheck {
  available: boolean
  executed: boolean
  passed: boolean
  errorCount?: number
  warningCount?: number
  summary?: string
}

function verificationStage(
  check: AiIntakeFastcheck | null | undefined,
  mpc: RtlStudioMpc66Check | null,
  validTop: boolean,
): AiIntakeStage {
  if (check && !check.available)
    return { state: 'unavailable', summary: 'Fastcheck 工具不可用，尚未验证 RTL。' }
  if (!validTop) return { state: 'pending', summary: '请先确认设计顶层模块。' }
  if (mpc && !mpc.passed) return { state: 'fail', summary: mpc.summary }
  if (!check?.executed) return { state: 'pending', summary: '等待 Fastcheck 执行。' }
  const failed = !check.passed || (check.errorCount ?? 0) > 0
  const warnings = (check.warningCount ?? 0) > 0
  const state = failed ? 'fail' : warnings || mpc?.issues.length ? 'warn' : 'pass'
  const verdict = failed ? '未通过' : warnings ? '有警告' : '通过'
  const details = ['Fastcheck ' + verdict]
  if (check.errorCount != null) details.push(check.errorCount + ' 个错误')
  if (check.warningCount != null) details.push(check.warningCount + ' 个警告')
  if (mpc?.issues.length) details.push('MPC66 有警告')
  if (check.summary) details.push(check.summary)
  return {
    state,
    summary: details.join(' · '),
  }
}

export function buildPhasedIntakeReport(input: {
  files: readonly RtlSource[]
  topModule?: string | null
  mpcContract?: RtlStudioTargetContract
  fastcheck?: AiIntakeFastcheck | null
}): AiPhasedIntakeReport {
  const scan = scanRtl(input.files, input.topModule)
  const info = describeStructure(scan)
  const { validTop } = scan
  const findings = analyzeRtlDesignability(scan.designFiles)
  const mpc66Check =
    input.mpcContract === 'mpc66_v1' || (!input.mpcContract && info.mpc66Detected)
      ? checkMpc66Top(scan)
      : null
  const clock = info.noClockRecommended
    ? '建议无时钟模式'
    : info.clockPort
      ? '时钟 ' + info.clockPort
      : '请确认时钟'
  return {
    structure: {
      ...info,
      state: validTop ? 'pass' : 'fail',
      summary: validTop
        ? `顶层 ${info.recommendedTop} · ${clock}${info.resetPort ? ' · 复位 ' + info.resetPort : ''}`
        : '未识别到唯一且完整的设计顶层，请检查模块声明。',
    },
    designability: {
      findings,
      state: findings.length ? 'warn' : validTop ? 'pass' : 'pending',
      summary: findings.length
        ? `发现 ${findings.length} 项词法风险，请核对源码。`
        : validTop
          ? '词法检查未发现常见风险。'
          : '等待有效的设计源码。',
    },
    verification: verificationStage(input.fastcheck, mpc66Check, validTop),
    mpc66Check,
  }
}
