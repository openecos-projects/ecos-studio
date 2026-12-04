import { ref, watch, type Ref } from 'vue'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { clockConstraintCandidates, inspectClockConstraint } from './clockInspector'
import { projectSourcePath } from './logSourceLinks'

export function useClockInspector(
  root: Readonly<Ref<string | undefined>>,
  configuredFile: Readonly<Ref<string | undefined>>,
) {
  const visible = ref(false)
  const loading = ref(false)
  const constraint = ref<ReturnType<typeof inspectClockConstraint>>(null)
  watch(
    [visible, root, configuredFile],
    async ([open, projectRoot, configured], _, cleanup) => {
      let current = true
      cleanup(() => {
        current = false
      })
      constraint.value = null
      loading.value = false
      if (!open || !projectRoot) return

      loading.value = true
      const files = clockConstraintCandidates(
        configured ? projectSourcePath(configured, projectRoot) : undefined,
      )
      const candidates = await Promise.all(
        files.map(async (file) => ({
          file,
          content: await readOptionalProjectTextFile(file, {
            projectPath: projectRoot,
          }).catch(() => null),
        })),
      )
      if (!current) return
      constraint.value = inspectClockConstraint(candidates)
      loading.value = false
    },
  )
  return { visible, loading, constraint }
}
