import { compileSafeRegex } from './safeRegex'
import { presentLog } from '@/components/logPresentation'

export type FlowLogSeverity = 'all' | 'warnings' | 'errors'

export interface FlowLogFilter {
  severity: FlowLogSeverity
  query: string
  regex: boolean
  collapseDividers: boolean
}

export function filterFlowLog(content: string, options: FlowLogFilter) {
  const lines = content ? presentLog(content) : []
  // A terminal newline terminates the previous line.
  if (lines[lines.length - 1]?.text === '') lines.pop()
  const stats = {
    total: lines.length,
    errorCount: 0,
    warningCount: 0,
    firstErrorLine: null as number | null,
    firstWarningLine: null as number | null,
  }
  const regex =
    options.regex && options.query ? compileSafeRegex(options.query, 'i') : null
  const regexError = regex?.ok === false ? regex.reason : null
  const invalidRegex = regexError !== null
  const query = options.regex ? '' : options.query.toLowerCase()
  const filtered = []
  const lineNumbers: number[] = []
  for (const line of lines) {
    if (line.tone === 'error') {
      stats.errorCount++
      stats.firstErrorLine ??= line.number
    }
    if (line.tone === 'warning') {
      stats.warningCount++
      stats.firstWarningLine ??= line.number
    }
    if (options.severity === 'errors' && line.tone !== 'error') continue
    if (options.severity === 'warnings' && line.tone !== 'warning') continue
    if (regex?.ok && !regex.test(line.text)) continue
    if (query && !line.text.toLowerCase().includes(query)) continue
    if (options.collapseDividers && /^\s*(?:\*{4,}|={4,}|-{4,})\s*$/.test(line.text))
      continue
    filtered.push(line.text)
    lineNumbers.push(line.number)
  }
  return { stats, text: filtered.join('\n'), lineNumbers, invalidRegex, regexError }
}
