import { computed, ref, shallowRef, watch } from 'vue'
import type { WorkspaceParameterCatalogEntry } from '@ecos-studio/shared'
import { updateWorkspaceConfigurationApi } from '@/api/workspace'
import { isFlowExecutionActiveForWorkspace } from '@/composables/useFlowRunner'
import { useWorkspace } from '@/composables/useWorkspace'
import { useWorkspaceLifecycle } from '@/composables/useWorkspaceLifecycle'
import { useI18n } from '@/i18n'
import { readOptionalProjectTextFile, writeProjectTextFile } from '@/utils/projectFiles'
import { useWorkbenchI18n } from '../workbench-v2/workbenchV2I18n'

const dbPath = 'config/db_ecc.json'
const fields = ['thread_number', 'routing_layer_1st', 'spef_path', 'vcd_path'] as const
type Field = (typeof fields)[number]
type DbDocument = {
  INPUT: Record<string, unknown>
  LayerSettings?: Record<string, unknown>
  OUTPUT?: Record<string, unknown>
}

function settings(data?: DbDocument) {
  return {
    thread_number: Number(data?.INPUT.thread_number ?? 4),
    routing_layer_1st: String(data?.LayerSettings?.routing_layer_1st ?? ''),
    spef_path: String(data?.INPUT.spef_path ?? ''),
    vcd_path: String(data?.INPUT.vcd_path ?? ''),
  }
}

export function useEccDbConfig(
  props: { catalog: WorkspaceParameterCatalogEntry[]; disabled?: boolean },
  onSaved: (parameters: Map<string, unknown>) => void,
) {
  const { t } = useI18n()
  const { label } = useWorkbenchI18n()
  const { showToast } = useWorkspace()
  const { session, resourceVersions, updateWorkspaceRevision, invalidate } =
    useWorkspaceLifecycle()
  const data = shallowRef<DbDocument>()
  const draft = ref(settings())
  const loading = ref(false)
  const saving = ref(false)
  const error = ref('')
  const supported = computed(() => new Set(props.catalog.map((entry) => entry.id)))
  const layerEditable = computed(() => supported.value.has('route.bottom_layer'))
  const isMutationLocked = computed(
    () =>
      props.disabled ||
      session.value.state !== 'active' ||
      !session.value.workspaceId ||
      isFlowExecutionActiveForWorkspace(session.value.projectRoot),
  )
  const changed = computed(() => {
    const original = settings(data.value)
    return fields.filter((key) => !Object.is(draft.value[key], original[key]))
  })
  const dirty = computed(() => !!data.value && changed.value.length > 0)
  const valid = computed(() => {
    const threads = draft.value.thread_number
    return (
      Number.isInteger(threads) &&
      threads >= 1 &&
      threads <= 256 &&
      (!changed.value.includes('routing_layer_1st') ||
        (layerEditable.value && !!draft.value.routing_layer_1st.trim()))
    )
  })
  let generation = 0
  let revision: number | undefined

  async function read(projectPath: string): Promise<DbDocument> {
    const text = await readOptionalProjectTextFile(dbPath, { projectPath })
    if (text == null)
      throw new Error(
        label(
          'No config/db_ecc.json in this workspace.',
          '此工作区没有 config/db_ecc.json。',
        ),
      )
    const parsed = JSON.parse(text)
    if (
      !parsed?.INPUT ||
      typeof parsed.INPUT !== 'object' ||
      Array.isArray(parsed.INPUT)
    ) {
      throw new Error(
        label(
          'Invalid db_ecc.json: expected INPUT.',
          'db_ecc.json 格式错误：缺少有效的 INPUT。',
        ),
      )
    }
    return parsed
  }

  async function reload(preserve = false) {
    const request = ++generation
    const { projectRoot, state, workspaceRevision } = session.value
    error.value = ''
    if (!preserve) {
      data.value = undefined
      draft.value = settings()
    }
    loading.value = state === 'active' && !!projectRoot
    if (!loading.value) return
    try {
      const result = await read(projectRoot)
      if (generation !== request) return
      const next = settings(result)
      if (preserve && dirty.value) {
        const original = settings(data.value)
        if (changed.value.some((key) => original[key] !== next[key])) {
          throw new Error(
            label(
              'ECC DB changed externally. Reload before saving.',
              'ECC DB 已在外部更改，请重新加载后保存。',
            ),
          )
        }
        for (const key of changed.value) Object.assign(next, { [key]: draft.value[key] })
      }
      revision = workspaceRevision
      data.value = result
      draft.value = next
    } catch (cause) {
      if (generation === request)
        error.value = cause instanceof Error ? cause.message : String(cause)
    } finally {
      if (generation === request) loading.value = false
    }
  }

  watch(
    [
      () => session.value.sessionId,
      () => session.value.workspaceId,
      () => session.value.projectRoot,
      () => session.value.state,
    ],
    () => {
      saving.value = false
      void reload()
    },
    { immediate: true, flush: 'sync' },
  )
  watch(
    () => resourceVersions.value['step-config'],
    () => {
      if (!saving.value) void reload(true)
    },
  )

  async function save() {
    if (
      !dirty.value ||
      !valid.value ||
      loading.value ||
      saving.value ||
      isMutationLocked.value ||
      error.value
    )
      return
    const { sessionId, workspaceId, projectRoot } = session.value
    const current = () =>
      session.value.sessionId === sessionId &&
      session.value.workspaceId === workspaceId &&
      session.value.projectRoot === projectRoot
    const native = new Map<string, unknown>()
    const legacy: Field[] = []
    for (const key of changed.value) {
      const id = key === 'routing_layer_1st' ? 'route.bottom_layer' : `db.${key}`
      if (supported.value.has(id)) native.set(id, draft.value[key])
      else legacy.push(key)
    }
    let applied = false
    saving.value = true
    try {
      if (native.size) {
        if (revision == null || revision !== session.value.workspaceRevision)
          throw new Error(t('stepConfigRevisionUnavailable'))
        const result = await updateWorkspaceConfigurationApi({
          commandId: crypto.randomUUID(),
          workspaceHandle: workspaceId,
          expectedWorkspaceRevision: revision,
          configuration: { design: {}, pdk: {}, parameters: Object.fromEntries(native) },
        })
        if (!current()) return
        if (
          !('workspaceRevision' in result) ||
          typeof result.workspaceRevision !== 'number'
        )
          throw new Error(t('stepConfigRevisionUnavailable'))
        updateWorkspaceRevision(result.workspaceRevision, sessionId)
        applied = true
        onSaved(native)
      }
      if (legacy.length) {
        const latest = await read(projectRoot)
        if (!current()) return
        if (isMutationLocked.value) throw new Error(t('stepConfigSaveUnavailable'))
        for (const key of legacy) {
          if (latest.INPUT[key] !== data.value?.INPUT[key])
            throw new Error(
              label(
                'ECC DB changed externally. Reload before saving.',
                'ECC DB 已在外部更改，请重新加载后保存。',
              ),
            )
          latest.INPUT[key] = draft.value[key]
        }
        await writeProjectTextFile(dbPath, `${JSON.stringify(latest, null, 2)}\n`, {
          projectPath: projectRoot,
        })
        if (!current()) return
        applied = true
      }
      showToast({
        severity: legacy.length ? 'warn' : 'success',
        summary: label('ECC DB saved', 'ECC DB 已保存'),
        detail: legacy.length
          ? label(
              'Older ECC: unsupported settings were saved directly to db_ecc.json and may be regenerated.',
              '旧版 ECC：不支持的设置已直接写入 db_ecc.json，重新生成配置时可能被覆盖。',
            )
          : undefined,
      })
    } catch (cause) {
      if (current())
        showToast({
          severity: 'error',
          summary: applied
            ? label(
                'ECC parameters saved; db_ecc.json update failed',
                'ECC 参数已保存，但更新 db_ecc.json 失败',
              )
            : label('ECC DB save failed', 'ECC DB 保存失败'),
          detail: cause instanceof Error ? cause.message : String(cause),
        })
    } finally {
      if (current()) {
        saving.value = false
        if (applied) {
          data.value = undefined
          draft.value = settings()
          invalidate('all', { sessionId })
        }
      }
    }
  }
  return {
    data,
    draft,
    dirty,
    valid,
    layerEditable,
    loading,
    saving,
    isMutationLocked,
    error,
    reload,
    save,
  }
}
