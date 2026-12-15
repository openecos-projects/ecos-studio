import {
  normalizeLogContent,
  presentLog,
  type LogLineTone,
} from '@/components/logPresentation'
import type { FlowLogSeverity } from '@/components/workbench/flowLogFilter'
import { compileSafeRegex, type SafeRegexError } from '@/components/workbench/safeRegex'
import { useI18n } from '@/i18n'
import { extractLogSourceLinks, type LogSourceLocation } from './logSourceLinks'

interface StepLogIdentity {
  stepName: string
  tool: string
  truncated?: boolean
}

export function stepLogKey({ stepName, tool }: StepLogIdentity): string {
  return `${stepName}\u001f${tool}`
}

export interface StepLogMatch {
  lineNumber: number
  text: string
  severity: LogLineTone
  sourceLink?: LogSourceLocation
}

interface StepLogSearchGroup {
  stepName: string
  tool: string
  matchCount: number
  matches: StepLogMatch[]
}

const MAX_STEP_MATCHES = 100
const MAX_SEARCH_MATCHES = 500
const MAX_SEARCH_CHARS = 8 * 1024 * 1024
const MAX_REGEX_CHARS = 2 * 1024 * 1024
const MAX_MATCH_PREVIEW = 1000

export function searchAllStepLogs(
  segments: readonly StepLogIdentity[],
  contentByKey: Readonly<Record<string, string>>,
  options: { query: string; regex?: boolean; severity?: FlowLogSeverity },
) {
  const groups: StepLogSearchGroup[] = []
  const result = {
    groups,
    matchCount: 0,
    truncated: false,
    regexError: null as SafeRegexError | null,
  }
  if (!options.query.trim()) return result
  const query = options.query.toLowerCase()
  const regex = options.regex ? compileSafeRegex(options.query, 'i') : undefined
  if (regex?.ok === false) return { ...result, regexError: regex.reason }

  const perStep = new Map<string, number>()
  let remaining = options.regex ? MAX_REGEX_CHARS : MAX_SEARCH_CHARS
  for (const { stepName, tool, truncated } of segments) {
    const content = contentByKey[stepLogKey({ stepName, tool })]
    if (!content) continue
    if (!remaining) {
      result.truncated = true
      break
    }
    result.truncated ||= Boolean(truncated) || content.length > remaining
    const text = normalizeLogContent(content.slice(0, remaining))
    const complete = content.length <= remaining
    remaining -= Math.min(remaining, content.length)
    const matches: StepLogMatch[] = []
    for (let start = 0, lineNumber = 1; start < text.length; lineNumber++) {
      const newline = text.indexOf('\n', start)
      if (newline < 0 && !complete) break
      const line = text.slice(start, newline < 0 ? text.length : newline)
      start = newline < 0 ? text.length : newline + 1
      if (regex && line.length > 8192) {
        result.truncated = true
        continue
      }
      const offset = regex ? 0 : line.toLowerCase().indexOf(query)
      if (offset < 0 || (regex?.ok && !regex.test(line))) continue
      const severity = presentLog(line)[0]!.tone
      if (options.severity === 'errors' && severity !== 'error') continue
      if (options.severity === 'warnings' && severity !== 'warning') continue
      const count = perStep.get(stepName) ?? 0
      if (count === MAX_STEP_MATCHES || result.matchCount === MAX_SEARCH_MATCHES) {
        result.truncated = true
        break
      }
      const from = Math.max(0, offset - 120)
      const to = from + MAX_MATCH_PREVIEW
      matches.push({
        lineNumber,
        text: `${from ? '…' : ''}${line.slice(from, to)}${to < line.length ? '…' : ''}`,
        severity,
        sourceLink: extractLogSourceLinks(line)[0],
      })
      perStep.set(stepName, count + 1)
      result.matchCount++
    }
    if (matches.length)
      groups.push({ stepName, tool, matchCount: matches.length, matches })
    if (result.matchCount === MAX_SEARCH_MATCHES && result.truncated) break
  }
  return result
}

interface DiffLine {
  kind: ' ' | '+' | '-'
  text: string
}

export interface DiffHunk {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: DiffLine[]
}

interface StepLogDiffOptions {
  ignoreTimestamps?: boolean
  baselineWorkspacePath?: string
  currentWorkspacePath?: string
  contextLines?: number
}

const MAX_DIFF_CHARS = 512 * 1024
const MAX_DIFF_LINES = 24_000
const MAX_LCS_CELLS = 1_000_000
const DIFF_LOOKAHEAD = 12
const MAX_HUNK_LINES = 600
const MAX_HUNK_CHARS = 96 * 1024
const stamp =
  /^(?:\s*(?:\[\s*)?(?:(?:\d{8}|\d{4}-\d{2}-\d{2})[ T]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?|\d+:\d{2}(?::\d{2})?(?:[.,]\d+)?|\[?elapsed(?: time)?\s*[:=]?\s*\d+(?:\.\d+)?\s*(?:ms|s)?(?=\s|\]|$)|\d+(?:\.\d+)?\s*(?:ms|s)(?=\s|\]|$)|\d+\.\d+(?=\s*\]))\s*\]?\s*(?:[|:-]\s+)?)+/i

const eccStamp =
  /^(\s*\[[A-Z][A-Z0-9_-]*)\s+\d{8} \d{2}:\d{2}:\d{2}\s+[A-Za-z0-9]{8}(?=\s+[^\]\n]+\])/
const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function comparableLines(lines: string[], path?: string) {
  const root = path?.replace(/[\\/]+$/, '')
  const parts = root?.split(/[\\/]/)
  const name = parts?.[parts.length - 1]
  const workspace =
    root && parts && name
      ? new RegExp(
          [
            /^(?:[\\/]|[a-z]:[\\/])/i.test(root)
              ? parts.map(escapeRegex).join('[/\\\\]') +
                String.raw`(?=[/\\\s"'\x60:),\]]|$)`
              : '',
            String.raw`(?<=[/\\])${escapeRegex(name)}(?=[/\\])`,
          ]
            .filter(Boolean)
            .join('|'),
          /^[a-z]:|^\\\\/i.test(root) ? 'gi' : 'g',
        )
      : undefined
  return lines.map((line) => {
    const message = line.replace(eccStamp, '$1 <ts> <run>').replace(stamp, '')
    return workspace ? message.replace(workspace, '<workspace>') : message
  })
}

function diffInput(content: string) {
  const text = normalizeLogContent(content.slice(-MAX_DIFF_CHARS)).replace(/\n$/, '')
  const lines = text || content.endsWith('\n') ? text.split('\n') : []
  return {
    lines: lines.slice(-MAX_DIFF_LINES),
    truncated: content.length > MAX_DIFF_CHARS || lines.length > MAX_DIFF_LINES,
  }
}

export function computeStepLogDiff(
  baseline: string,
  current: string,
  options: StepLogDiffOptions = {},
) {
  const before = diffInput(baseline)
  const after = diffInput(current)
  const normalize = options.ignoreTimestamps ?? true
  const oldKeys = normalize
    ? comparableLines(before.lines, options.baselineWorkspacePath)
    : before.lines
  const newKeys = normalize
    ? comparableLines(after.lines, options.currentWorkspacePath)
    : after.lines
  const context = Math.min(10, Math.max(0, Math.floor(options.contextLines ?? 2)))
  const hunks: DiffHunk[] = []
  let truncated = before.truncated || after.truncated
  let added = 0
  let removed = 0
  let unchanged = 0
  let prefix = 0
  while (
    prefix < Math.min(oldKeys.length, newKeys.length) &&
    oldKeys[prefix] === newKeys[prefix]
  )
    prefix++
  let oldEnd = oldKeys.length
  let newEnd = newKeys.length
  while (
    oldEnd > prefix &&
    newEnd > prefix &&
    oldKeys[oldEnd - 1] === newKeys[newEnd - 1]
  ) {
    oldEnd--
    newEnd--
  }
  const width = newEnd - prefix + 1
  const cells = (oldEnd - prefix + 1) * width
  const lcs = cells <= MAX_LCS_CELLS ? new Uint32Array(cells) : undefined
  if (lcs) {
    for (let i = oldEnd - 1; i >= prefix; i--) {
      for (let j = newEnd - 1; j >= prefix; j--) {
        const cell = (i - prefix) * width + j - prefix
        lcs[cell] =
          oldKeys[i] === newKeys[j]
            ? 1 + lcs[cell + width + 1]!
            : Math.max(lcs[cell + width]!, lcs[cell + 1]!)
      }
    }
  }
  const edits: DiffLine[] = []
  let i = 0
  let j = 0
  while (i < oldKeys.length || j < newKeys.length) {
    if (
      i < oldKeys.length &&
      j < newKeys.length &&
      oldKeys[i] === newKeys[j] &&
      ((i < oldEnd && j < newEnd) || (i >= oldEnd && j >= newEnd))
    ) {
      edits.push({ kind: ' ', text: after.lines[j++]! })
      i++
      unchanged++
    } else if (!lcs && i < oldEnd && j < newEnd) {
      // Keep comparing nearby lines when the exact LCS would exceed its work budget.
      const oldSkip = oldKeys
        .slice(i + 1, Math.min(oldEnd, i + 1 + DIFF_LOOKAHEAD))
        .indexOf(newKeys[j]!)
      const newSkip = newKeys
        .slice(j + 1, Math.min(newEnd, j + 1 + DIFF_LOOKAHEAD))
        .indexOf(oldKeys[i]!)
      if (newSkip < 0 || (oldSkip >= 0 && oldSkip <= newSkip)) {
        edits.push({ kind: '-', text: before.lines[i++]! })
        removed++
      }
      if (oldSkip < 0 || (newSkip >= 0 && newSkip < oldSkip)) {
        edits.push({ kind: '+', text: after.lines[j++]! })
        added++
      }
    } else {
      const cell = (i - prefix) * width + j - prefix
      if (i < oldEnd && (j >= newEnd || (lcs && lcs[cell + width]! >= lcs[cell + 1]!))) {
        edits.push({ kind: '-', text: before.lines[i++]! })
        removed++
      } else {
        edits.push({ kind: '+', text: after.lines[j++]! })
        added++
      }
    }
  }
  truncated ||= !lcs
  const ranges: { start: number; end: number }[] = []
  edits.forEach(({ kind }, index) => {
    if (kind === ' ') return
    const start = Math.max(0, index - context)
    const end = Math.min(edits.length, index + context + 1)
    const previous = ranges[ranges.length - 1]
    if (previous && previous.end >= start) previous.end = end
    else ranges.push({ start, end })
  })
  let cursor = 0
  let oldLine = 0
  let newLine = 0
  let remainingLines = MAX_HUNK_LINES
  let remainingChars = MAX_HUNK_CHARS
  for (const { start, end } of ranges) {
    oldLine += start - cursor
    newLine += start - cursor
    const lines: DiffLine[] = []
    let oldCount = 0
    let newCount = 0
    for (
      let index = start;
      index < end && remainingLines && remainingChars > 0;
      index++
    ) {
      const line = edits[index]!
      const size = Math.min(line.text.length, remainingChars - 1)
      if (size < line.text.length) truncated = true
      lines.push(
        size < line.text.length
          ? { ...line, text: line.text.slice(0, size) + '…' }
          : line,
      )
      remainingChars -= size + 1
      remainingLines--
      if (line.kind !== '+') oldCount++
      if (line.kind !== '-') newCount++
    }
    if (lines.length) {
      hunks.push({
        oldStart: oldLine + Number(oldCount > 0),
        oldCount,
        newStart: newLine + Number(newCount > 0),
        newCount,
        lines,
      })
    }
    if (lines.length < end - start) {
      truncated = true
      break
    }
    oldLine += oldCount
    newLine += newCount
    cursor = end
  }
  return { added, removed, unchanged, hunks, truncated }
}

const messages = {
  modes: ['Log view', '日志视图'],
  current: ['Current Log', '当前日志'],
  search: ['Search All Steps', '跨步全文检索'],
  diff: ['Diff vs Baseline', '对比基线日志'],
  searchInput: ['Search step logs', '检索各步骤日志'],
  searchAction: ['Search', '检索'],
  regex: ['Regular expression', '正则表达式'],
  severity: ['Severity', '严重程度'],
  searching: ['Loading step logs…', '正在加载各步骤日志…'],
  noMatches: ['No matching lines', '未找到匹配行'],
  partialSearch: [
    'Some logs or matches are outside the search limits.',
    '部分日志或匹配行超出检索范围。',
  ],
  failedSearch: ['Some step logs could not be loaded.', '部分步骤日志加载失败。'],
  syntax: ['Invalid regular expression.', '正则表达式无效。'],
  unsupported: [
    'Unsupported regular expression construct.',
    '正则表达式包含不支持的结构。',
  ],
  length: ['Regular expression is too long.', '正则表达式过长。'],
  complexity: [
    'Regular expression exceeds the complexity limit.',
    '正则表达式超出复杂度上限。',
  ],
  selfBaseline: ['This workspace is the baseline.', '当前工作区已是基线。'],
  ignoreTimestamps: ['Ignore timestamps and workspace paths', '忽略时间戳和工作区路径'],
  baseline: ['Baseline', '基线'],
  loadingDiff: ['Loading logs for comparison…', '正在加载对比日志…'],
  missingCurrent: ['No current log is available for this step.', '此步骤暂无当前日志。'],
  missingBaseline: [
    'No baseline log is available for this step.',
    '此步骤暂无基线日志。',
  ],
  failedDiff: ['Could not load logs for comparison.', '无法加载对比日志。'],
  noChanges: ['No line changes in the compared logs.', '已对比的日志没有行级变更。'],
  partialDiff: [
    'Comparison is limited to the available log tails and preview.',
    '对比仅涵盖可用日志尾部及预览范围。',
  ],
} as const

export function useWorkbenchLogI18n() {
  const { locale } = useI18n()
  return (key: keyof typeof messages) => messages[key][locale.value === 'zh-CN' ? 1 : 0]
}
