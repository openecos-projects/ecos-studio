import { shallowRef } from 'vue'

export type AgentContextIntent = {
  kind: 'diagnose_failure' | 'optimize_spec' | 'analyze_timing' | 'general'
  projectPath?: string
  workspaceId?: string
  summary?: string
}

export type AgentSlotAdapter = {
  isAvailable: () => boolean
  isOpen: () => boolean
  toggle: () => void
  dispatchIntent?: (intent: AgentContextIntent) => void
}

const currentAdapter = shallowRef<AgentSlotAdapter | null>(null)

export function registerAgentSlotAdapter(adapter: AgentSlotAdapter | null): () => void {
  currentAdapter.value = adapter
  return () => {
    if (currentAdapter.value === adapter) currentAdapter.value = null
  }
}

export function isAgentSlotAvailable(): boolean {
  return currentAdapter.value?.isAvailable() ?? false
}

export function isAgentSlotOpen(): boolean {
  return isAgentSlotAvailable() && (currentAdapter.value?.isOpen() ?? false)
}

export function toggleAgentSlot(): void {
  if (isAgentSlotAvailable()) currentAdapter.value?.toggle()
}

export function dispatchAgentIntent(intent: AgentContextIntent): void {
  if (isAgentSlotAvailable()) currentAdapter.value?.dispatchIntent?.(intent)
}
