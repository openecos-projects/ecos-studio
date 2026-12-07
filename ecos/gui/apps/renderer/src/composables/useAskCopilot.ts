import { useCopilotStore } from '@/stores/copilotStore'

interface DiagnosticPrompt {
  prompt: string
  title?: string
  step?: string
  workspacePath?: string
}

export function useAskCopilot() {
  function askCopilot(request: DiagnosticPrompt) {
    const copilot = useCopilotStore()
    copilot.openWithPrompt(request.prompt, request.workspacePath)
  }

  return { askCopilot }
}
