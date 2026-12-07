import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useCopilotStore = defineStore('copilot', () => {
  const open = ref(false)
  const draft = ref('')
  let workspace: string | null = null

  function openWithPrompt(prompt: string, sourceWorkspace?: string): void {
    if (sourceWorkspace && sourceWorkspace !== workspace) return
    draft.value = prompt.slice(0, 16_384)
    open.value = true
  }

  function setWorkspace(path: string | null): void {
    if (path === workspace) return
    draft.value = ''
    workspace = path
  }

  return { open, draft, openWithPrompt, setWorkspace }
})
