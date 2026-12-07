import MarkdownIt from 'markdown-it'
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

export function renderCopilotMarkdown(text: string): string {
  return sanitizeHtml(markdown.render(text))
}
