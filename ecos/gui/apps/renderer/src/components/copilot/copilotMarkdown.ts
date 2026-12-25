import MarkdownIt from 'markdown-it'
import { ui } from '@/i18n/messages'
import { sanitizeHtml } from '@/utils/sanitizeHtml'

const markdown = new MarkdownIt({ html: false, linkify: true, typographer: true })
const linkOpen = markdown.renderer.rules.link_open
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index]
  const href = token?.attrGet('href') ?? ''
  if (/^https?:\/\//i.test(href)) {
    token?.attrSet('target', '_blank')
  } else {
    const attr = token?.attrIndex('href') ?? -1
    if (attr >= 0) token?.attrs?.splice(attr, 1)
  }
  return (
    linkOpen?.(tokens, index, options, env, renderer) ??
    renderer.renderToken(tokens, index, options)
  )
}
// Remote images can fetch model-supplied URLs as soon as a message renders.
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content ?? '')

// Electron streams these notices before the response using the same text
// channel. Only localize complete leading notice lines. Leave Markdown,
// indented evidence, and the stored conversation untouched.
const notices = new Set([
  '当前 ECC 不支持 timing-estimate。请更新 ECC 或设置 ECC_TIMING_ESTIMATE_BIN。',
  '本地快速评估不可用，请检查 ECC、PDK 和快照，或重新综合。',
  '离线工作区诊断（未调用模型）',
  '当前模型未开启工具调用，已切换为纯对话诊断。',
  '模型完成了工具查询，但未生成最终文字结论，请缩小范围或重试。',
])

export function renderCopilotMarkdown(text: string): string {
  const lines = text.split('\n')
  for (const [i, line] of lines.entries()) {
    if (!line) continue
    if (!notices.has(line)) break
    lines[i] = ui(line)
  }
  return sanitizeHtml(markdown.render(lines.join('\n')))
}
