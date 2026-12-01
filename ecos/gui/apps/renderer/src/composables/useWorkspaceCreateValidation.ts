import { computed, onScopeDispose, ref, watch } from 'vue'
import type {
  EccWorkspaceCreateValidationRequest,
  EccWorkspaceCreateValidationResult,
} from '@ecos-studio/shared'
import { toDesktopBridgeData } from '@/api/desktopPayload'
import { backendWorkspaceOptions } from '@/api/workspace'
import { loadWorkspaceParameterDisplayIndex } from '@/api/workspaceParameterCatalog'
import { getDesktopApi } from '@/platform/desktop'
import type { WorkspaceConfig } from '@/types'
import { normalizePath } from './workspaceReplacement'

export type WorkspaceCreateValidationState = 'idle' | 'checking' | 'checked' | 'failed'

// Each check copies the Project and runs ECC, so wait for edits to settle.
const DEFAULT_DEBOUNCE_MS = 800

/**
 * Check the Workspace a wizard would create by running Create's ECC commands
 * on a temporary copy of the Project in Electron main, debounced
 * on config changes. Results for an outdated config are discarded. Only
 * `error` issues block Create; warnings and an unavailable check do not.
 */
export function useWorkspaceCreateValidation(
  config: () => WorkspaceConfig | null,
  options: { debounceMs?: number } = {},
) {
  const state = ref<WorkspaceCreateValidationState>('idle')
  const result = ref<EccWorkspaceCreateValidationResult | null>(null)
  let generation = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  const signature = computed(() => {
    const value = config()
    return value ? JSON.stringify(value) : null
  })

  watch(
    signature,
    (key) => {
      const current = ++generation
      clearTimeout(timer)
      result.value = null
      if (key === null) {
        state.value = 'idle'
        return
      }
      state.value = 'checking'
      const snapshot = JSON.parse(key) as WorkspaceConfig
      timer = setTimeout(
        () => void check(snapshot, current),
        options.debounceMs ?? DEFAULT_DEBOUNCE_MS,
      )
    },
    { immediate: true },
  )

  onScopeDispose(() => {
    generation += 1
    clearTimeout(timer)
  })

  async function check(snapshot: WorkspaceConfig, current: number): Promise<void> {
    try {
      const next = await getDesktopApi().workspaceCreationModel.validate(
        await validationRequest(snapshot),
      )
      if (current !== generation) return
      result.value = next
      state.value = 'checked'
    } catch (error) {
      if (current !== generation) return
      console.warn('Failed to check the Workspace with ECC before creation.', error)
      state.value = 'failed'
    }
  }

  const errors = computed(
    () => result.value?.issues.filter((issue) => issue.severity === 'error') ?? [],
  )
  const warnings = computed(
    () => result.value?.issues.filter((issue) => issue.severity === 'warning') ?? [],
  )
  const blocksCreate = computed(
    () => state.value === 'checked' && errors.value.length > 0,
  )

  return { blocksCreate, errors, result, state, warnings }
}

/** The request `useWorkspace` submits for this config on Create. */
async function validationRequest(
  config: WorkspaceConfig,
): Promise<EccWorkspaceCreateValidationRequest> {
  const { designTool: _designTool, ...request } = backendWorkspaceOptions(
    config,
    normalizePath(config.directory),
    await loadWorkspaceParameterDisplayIndex(),
  )
  return toDesktopBridgeData(request) as unknown as EccWorkspaceCreateValidationRequest
}
