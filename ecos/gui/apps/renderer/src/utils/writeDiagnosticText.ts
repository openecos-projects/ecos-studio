import { sanitizeDiagnosticText } from '@ecos-studio/shared'
import { redactCopilotText } from '@ecos/ai-core/playbook'

export async function writeDiagnosticText(text: string) {
  if (window.ecosDesktop) return window.ecosDesktop.diagnostics.copyText(text)
  await navigator.clipboard.writeText(sanitizeDiagnosticText(redactCopilotText(text)))
}
