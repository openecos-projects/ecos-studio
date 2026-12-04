import { storeToRefs } from 'pinia'
import { useAgentShellStore } from '@/stores/agentShellStore'
import type { AgentSlotAdapter } from './agentSlotBridge'

export function createLegacyAgentAdapter(
  usesWorkspaceAgent: () => boolean,
): AgentSlotAdapter {
  const store = useAgentShellStore()
  const { homeAgentOpen, workspaceAgentOpen } = storeToRefs(store)

  return {
    isAvailable: () => true,
    isOpen: () => (usesWorkspaceAgent() ? workspaceAgentOpen.value : homeAgentOpen.value),
    toggle: () => {
      if (usesWorkspaceAgent()) store.toggleWorkspaceAgent()
      else store.toggleHomeAgent()
    },
  }
}
