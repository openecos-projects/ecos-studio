import { ref, watch, type Ref } from 'vue'
import { studioSourcesApi } from '@/api/studioSources'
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
      const readCandidate = async (file: string) => ({
        file,
        content: await readOptionalProjectTextFile(file, {
          projectPath: projectRoot,
        }).catch(() => null),
      })
      const configuredPath = configured && projectSourcePath(configured, projectRoot)
      let resolved = configuredPath
        ? inspectClockConstraint([await readCandidate(configuredPath)])
        : null
      if (!current) return
      if (!resolved) {
        const listing = await studioSourcesApi.listFiles(projectRoot).catch(() => null)
        if (!current) return
        const files = listing?.files ?? []
        const candidate =
          files.find(({ relativePath }) => relativePath === configuredPath) ??
          files.find(({ name }) => name.toLowerCase() === 'design.sdc') ??
          files.find(({ name }) => /\.sdc$/i.test(name)) ??
          files.find(({ name }) => /timing.*\.tcl$/i.test(name)) ??
          files.find(({ category }) => category === 'constraints')
        if (candidate) {
          const file = candidate.relativePath
          const source = await studioSourcesApi
            .readFile(projectRoot, file)
            .catch(() => null)
          resolved = source
            ? inspectClockConstraint([{ file, content: source.content }])
            : { file, periodNs: null }
        } else {
          resolved = inspectClockConstraint(
            await Promise.all(clockConstraintCandidates().map(readCandidate)),
          )
        }
      }
      if (!current) return
      constraint.value = resolved
      loading.value = false
    },
  )
  return { visible, loading, constraint }
}
