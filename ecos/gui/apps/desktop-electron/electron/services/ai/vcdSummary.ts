import { redactHostPaths } from './rtlRedaction'
import {
  classifySimulationOutput,
  type RtlStudioSimulationDiagnostics,
} from '@ecos/ai-core/rtl-studio'
import { redactSecrets } from '../copilot/copilotRedaction'
import {
  formatSignalValue,
  parseVcd,
  type ParsedWaveform,
  type WaveformSignal,
} from './vcdParser'
export { formatSignalValue, parseVcd } from './vcdParser'

export interface RtlStudioSimulationDiagnosticsInput {
  status: 'passed' | 'compile_error' | 'timeout' | 'runtime_error'
  passed: boolean
  stdout: string
  stderr: string
  vcdText?: string | null
  vcdOversized?: boolean
  limits?: {
    maxVcdBytes?: number
    maxSignals?: number
    maxTailEvents?: number
    maxFailedChecks?: number
  }
}

function bounded(value: number | undefined, fallback: number, cap: number) {
  return value !== undefined && Number.isFinite(value)
    ? Math.max(0, Math.min(Math.floor(value), cap))
    : fallback
}

function signalInfo(signal: WaveformSignal) {
  const scope = signal.scope.slice()
  if (scope[0] === '__ecc_rtl_studio_vcd_observer') scope.shift()
  if (/^(?:__ecc_tb|tb(?:_.*)?|.*_tb|testbench|tester)$/i.test(scope[0])) scope.shift()
  const name = [...scope, signal.name].join('.').slice(-80)
  const core = /^(?:clock|clk|reset|rst|io_in|io_out|io_oe)(?:\s*\[|$)/i.test(signal.name)
  // Prefer the DUT's port name over the harness wire connected to it.
  const dut = /^(?:u_)?(?:dut|uut)(?:_.*)?$/i.test(scope.at(-1) ?? '')
  const rank = (dut ? 4 : scope.length ? 2 : 0) + Number(core)
  return { signal, name, core, depth: scope.length, rank }
}

function formatted(signal: WaveformSignal, value?: string) {
  return formatSignalValue(
    value,
    signal.width,
    signal.width === 1 ? 'bin' : 'hex',
    signal.kind,
  ).slice(0, 48)
}

function selectSignals(parsed: ParsedWaveform, limit: number) {
  const aliases = new Map<string, ReturnType<typeof signalInfo>>()
  for (const signal of parsed.signals) {
    const info = signalInfo(signal)
    const current = aliases.get(signal.code)
    if (
      !current ||
      info.rank > current.rank ||
      (info.rank === current.rank && info.depth < current.depth)
    ) {
      aliases.set(signal.code, info)
    }
  }

  return [...aliases.values()]
    .map((info) => {
      const changes = parsed.changesBySignalId[info.signal.id]
      const last = changes.at(-1)
      const hasUnknown =
        !!last &&
        (/[xz]/i.test(last.value) ||
          changes.some((c) => c.time > 0 && /[xz]/i.test(c.value)))
      return { ...info, changes, hasUnknown }
    })
    .sort(
      (a, b) =>
        Number(b.hasUnknown) - Number(a.hasUnknown) ||
        Number(b.core) - Number(a.core) ||
        Number(b.changes.length > 0) - Number(a.changes.length > 0) ||
        a.depth - b.depth,
    )
    .slice(0, limit)
}

function waveform(
  text: string,
  limits: RtlStudioSimulationDiagnosticsInput['limits'] = {},
) {
  const maxBytes = bounded(limits.maxVcdBytes, 2 * 1024 ** 2, 2 * 1024 ** 2)
  const parsed = parseVcd(text, { maxBytes, maxSignals: 128, maxTransitions: 50_000 })
  const { timescale, endTime, totalTransitions, truncated } = parsed
  if (parsed.parseWarnings?.length)
    return {
      signals: [],
      tailEvents: [],
      waveformSummary: undefined,
      totalTransitions: undefined,
    }
  const selected = selectSignals(parsed, bounded(limits.maxSignals, 20, 32))
  const times = new Set<number>()
  const names = new Set<string>()
  const signals = selected.map(({ name, changes, signal, hasUnknown }, index) => {
    for (const change of changes) times.add(change.time)
    if (names.has(name)) name = name.slice(0, 76) + '#' + index
    names.add(name)
    return {
      name,
      width: signal.width,
      transitions: changes.length,
      hasUnknown,
      lastValue: formatted(signal, changes.at(-1)?.value),
    }
  })
  const tailSize = bounded(limits.maxTailEvents, 8, 16)
  const stamps = [...times]
    .sort((a, b) => a - b)
    .slice(Math.max(0, times.size - tailSize))
  const tailEvents = stamps.map((time) => {
    const entries: [string, string][] = []
    for (const [index, { changes, signal }] of selected.entries()) {
      const change = changes.findLast((c) => c.time === time)
      if (change) entries.push([signals[index].name, formatted(signal, change.value)])
      if (entries.length === 12) break
    }
    return { time, changes: Object.fromEntries(entries) }
  })
  const signalCount = parsed.signals.length
  return {
    signals,
    tailEvents,
    ...(signalCount || totalTransitions
      ? {
          totalTransitions,
          waveformSummary: {
            timescale,
            endTime,
            signalCount,
            totalTransitions,
            truncated,
          },
        }
      : {}),
  }
}

export function summarizeSimulationDiagnostics(
  input: RtlStudioSimulationDiagnosticsInput,
): RtlStudioSimulationDiagnostics {
  const { passed, status, stdout, stderr, limits } = input
  const wave: ReturnType<typeof waveform> = input.vcdText
    ? waveform(input.vcdText, limits)
    : { signals: [], tailEvents: [] }
  const xzSignals = wave.signals.filter((s) => s.hasUnknown).map((s) => s.name)
  const { failureKind, failedChecks, summary } = classifySimulationOutput(
    {
      compiled: status !== 'compile_error',
      timedOut: status === 'timeout',
      stdout,
      stderr,
      xzSignals,
      exitCode: passed ? 0 : 1,
    },
    { passed, maxFailedChecks: bounded(limits?.maxFailedChecks, 8, 16) },
  )
  const parts = [summary]
  if (wave.waveformSummary)
    parts.push(
      wave.waveformSummary.signalCount + ' 个信号，' + wave.totalTransitions + ' 次变化',
    )
  if (input.vcdOversized) {
    parts.push('VCD 超出大小限制')
    if (wave.waveformSummary) wave.waveformSummary.truncated = true
  } else if (wave.waveformSummary?.truncated) parts.push('波形已截断')
  return { failureKind, failedChecks, xzSignals, ...wave, summary: parts.join('；') }
}

export function cleanDiagnostic(text: string, secret?: string | null) {
  return redactHostPaths(redactSecrets(text, secret ?? null)).replace(
    /\$(?:scope|var|enddefinitions|dumpvars|timescale|version|date|upscope)\b[^\r\n]*/gi,
    '[VCD]',
  )
}

export function sanitizeSimulationDiagnostics(
  d: RtlStudioSimulationDiagnostics,
  secret?: string | null,
  redact = (s: string) => s,
): RtlStudioSimulationDiagnostics {
  const clean = (text: string) => cleanDiagnostic(redact(text), secret)
  return {
    failureKind: d.failureKind,
    summary: clean(d.summary),
    failedChecks: d.failedChecks.map(clean),
    signals: d.signals.map(({ name, width, transitions, lastValue, hasUnknown }) => ({
      name: clean(name),
      width,
      transitions,
      lastValue: clean(lastValue),
      hasUnknown,
    })),
    xzSignals: d.xzSignals.map(clean),
    tailEvents: d.tailEvents.map(({ time, changes }) => ({
      time,
      changes: Object.fromEntries(
        Object.entries(changes).map(([key, value]) => [clean(key), clean(value)]),
      ),
    })),
    totalTransitions: d.totalTransitions,
    waveformSummary: d.waveformSummary && {
      ...d.waveformSummary,
      timescale: clean(d.waveformSummary.timescale),
    },
  }
}
