import { computed, reactive, ref } from 'vue'

export interface FrontendSourceTab {
  path: string
  label: string
}

export function useFrontendSourceTabs() {
  const tabs = ref<FrontendSourceTab[]>([])
  const activePath = ref('')
  const dirtyPaths = reactive(new Set<string>())
  const activeTab = computed(
    () => tabs.value.find((tab) => tab.path === activePath.value) ?? null,
  )

  function openOrActivate(source: FrontendSourceTab): void {
    const index = tabs.value.findIndex((tab) => tab.path === source.path)
    if (index === -1) tabs.value.push(source)
    else tabs.value[index] = source
    activePath.value = source.path
  }

  function setDirty(path: string, dirty: boolean): void {
    if (dirty) dirtyPaths.add(path)
    else dirtyPaths.delete(path)
  }

  function close(path: string, discard = false): boolean {
    const index = tabs.value.findIndex((tab) => tab.path === path)
    if (index < 0 || (dirtyPaths.has(path) && !discard)) return false
    tabs.value.splice(index, 1)
    dirtyPaths.delete(path)
    if (path === activePath.value) {
      activePath.value = (tabs.value[index] ?? tabs.value[index - 1])?.path ?? ''
    }
    return true
  }

  function deactivate(): void {
    activePath.value = ''
  }

  return {
    tabs,
    activeTab,
    openOrActivate,
    close,
    setDirty,
    deactivate,
    isDirty: (path: string) => dirtyPaths.has(path),
  }
}
