import { inject, type InjectionKey, type Ref } from 'vue'
import { useAgentShellStore, type AgentShellMode } from '@/stores/agentShellStore'

export interface AskAgentRequest {
  prompt: string
  title?: string
  step?: string
  workspacePath?: string
}

export interface PendingAskAgentRequest {
  id: string
  prompt: string
  targetSessionId: string
  targetWorkspacePath?: string
}

export const workspaceAskAgentAvailable: InjectionKey<Readonly<Ref<boolean>>> = Symbol(
  'workspaceAskAgentAvailable',
)

export function normalizeAskAgentWorkspacePath(path?: string): string {
  return (path ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
}

export function useAskAgent() {
  const workspaceAvailable = inject(workspaceAskAgentAvailable, null)

  function askAgent(request: AskAgentRequest): void {
    const agentShell = useAgentShellStore()
    const targetWorkspacePath = normalizeAskAgentWorkspacePath(request.workspacePath)
    const shell: AgentShellMode = targetWorkspacePath ? 'workspace' : 'home'
    const matchesTarget = (tab: (typeof agentShell.tabs)[number] | null) =>
      tab?.mode === shell &&
      normalizeAskAgentWorkspacePath(tab.workspacePath) === targetWorkspacePath

    const active = agentShell.activeTab
    const target =
      (matchesTarget(active) ? active : agentShell.tabs.find(matchesTarget)) ??
      agentShell.createTab({
        mode: shell,
        workspacePath: targetWorkspacePath || undefined,
        step: request.step,
      })
    agentShell.enqueueAskAgent({
      id: crypto.randomUUID(),
      prompt: request.prompt,
      targetSessionId: target.id,
      targetWorkspacePath: targetWorkspacePath || undefined,
    })
    agentShell.activateTab(target.id)
    if (shell === 'workspace' && workspaceAvailable?.value)
      agentShell.openWorkspaceAgent()
    else agentShell.openHomeAgent()
  }

  return { askAgent }
}
