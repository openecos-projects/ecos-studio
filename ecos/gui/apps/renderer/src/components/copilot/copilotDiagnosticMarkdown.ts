import type { CopilotTurnView } from '@/stores/copilotStore'

function fenced(value: unknown, language = ''): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value, null, 2) ?? '')
  const ticks = Math.max(2, ...Array.from(text.matchAll(/`+/g), ([part]) => part.length))
  const fence = '`'.repeat(ticks + 1)
  return `${fence}${language}\n${text}\n${fence}`
}

export function copilotDiagnosticMarkdown(turns: CopilotTurnView[]): string {
  const scoped = turns.filter((turn) => turn.context)
  const workspace = scoped[0]?.context?.workspacePath
  const sections = ['# EDA Copilot 诊断报告']
  if (workspace) sections.push('## Workspace', fenced(workspace))
  for (const [index, turn] of scoped.entries()) {
    sections.push(`## 对话 ${index + 1}`, '### 用户问题', fenced(turn.prompt))
    if (turn.text) sections.push('### Copilot 分析', turn.text)
    if (turn.error) sections.push('### 错误', fenced(turn.error))
    if (turn.traces.length) sections.push('### 工具发现')
    for (const { call, result } of turn.traces) {
      sections.push(
        fenced(
          {
            tool: call.name,
            source: call.source,
            args: call.args,
            status: result ? (result.ok ? 'OK' : 'ERR') : 'pending',
            result: result?.result,
          },
          'json',
        ),
      )
    }
    if (turn.candidates.length) sections.push('### 候选参数预览')
    for (const { candidateId, summary, diffPreview, adopted } of turn.candidates) {
      sections.push(fenced({ candidateId, summary, diffPreview, adopted }, 'json'))
    }
    if (turn.captures.length) sections.push('### 版图截图')
    for (const { step, outputPath, width, height, byteLength } of turn.captures) {
      sections.push(fenced({ step, outputPath, width, height, byteLength }, 'json'))
    }
  }
  return sections.join('\n\n') + '\n'
}
