import { computed, ref, watch, type Ref } from 'vue'
import {
  clockConstraintCandidates,
  inspectClockConstraint,
  joinLocalPath,
  type ProjectManifest,
} from '@ecos-studio/shared'
import { studioSourcesApi } from '@/api/studioSources'
import { workspaceParameters } from '@/components/project-hub/projectHubWorkspaces'
import { getOptionalStudioSourcesApi } from '@/platform/desktop'
import { nextWorkspaceId } from '@/utils/backendProjectManagement'
import { readOptionalProjectTextFile } from '@/utils/projectFiles'
import { listProjectManagementEntries } from '@/utils/projectManagementRead'
import { requestWorkspaceWizard } from '@/utils/workspaceNavigation'
import { projectSourcePath } from './logSourceLinks'

export function useClockInspector(
  root: Readonly<Ref<string | undefined>>,
  configuredFile: Readonly<Ref<string | undefined>>,
) {
  const visible = ref(false)
  const loading = ref(false)
  const constraint = ref<ReturnType<typeof inspectClockConstraint>>(null)
  const source = ref<{ content: string; mtimeMs?: number; readonly?: boolean }>()
  const revision = ref(0)
  watch(
    [visible, root, configuredFile, revision],
    async ([open, projectRoot, configured], _, cleanup) => {
      let current = true
      cleanup(() => {
        current = false
      })
      constraint.value = null
      source.value = undefined
      loading.value = false
      if (!open || !projectRoot) return

      loading.value = true
      const sourcesAvailable = Boolean(getOptionalStudioSourcesApi())
      const readCandidate = async (file: string) => {
        const result = sourcesAvailable
          ? await studioSourcesApi.readFile(projectRoot, file).catch(() => null)
          : await readOptionalProjectTextFile(file, { projectPath: projectRoot }).catch(
              () => null,
            )
        return typeof result === 'string'
          ? { file, content: result }
          : {
              file,
              content: result?.content ?? null,
              mtimeMs: result?.mtimeMs,
              readonly: result?.readonly,
            }
      }
      const configuredPath = configured && projectSourcePath(configured, projectRoot)
      let candidate = configuredPath ? await readCandidate(configuredPath) : undefined
      if (!current) return
      if (candidate?.content == null) {
        const listing = sourcesAvailable
          ? await studioSourcesApi.listFiles(projectRoot).catch(() => null)
          : null
        if (!current) return
        const files = listing?.files ?? []
        const entry =
          files.find(({ relativePath }) => relativePath === configuredPath) ??
          files.find(({ name }) => name.toLowerCase() === 'design.sdc') ??
          files.find(({ name }) => /\.sdc$/i.test(name)) ??
          files.find(({ name }) => /timing.*\.tcl$/i.test(name)) ??
          files.find(({ category }) => category === 'constraints')
        if (entry) {
          candidate = await readCandidate(entry.relativePath)
        } else {
          const fallback = await Promise.all(
            clockConstraintCandidates().map(readCandidate),
          )
          candidate = fallback.find(({ content }) => content !== null)
        }
      }
      if (!current) return
      if (candidate) {
        constraint.value = inspectClockConstraint([candidate]) ?? {
          file: candidate.file,
          periodNs: null,
        }
        if (candidate.content !== null)
          source.value = { ...candidate, content: candidate.content }
      }
      loading.value = false
    },
  )
  return {
    visible,
    loading,
    constraint,
    rawContent: computed(() => source.value?.content),
    mtimeMs: computed(() => source.value?.mtimeMs),
    readonly: computed(() => source.value?.readonly ?? false),
    refresh: () => revision.value++,
  }
}

export async function openClockVerificationBranch(
  project: ProjectManifest,
  workspaceId: string,
  isCurrent: () => boolean,
) {
  const root = project.root_path
  const occupied = await listProjectManagementEntries(root)
  if (!isCurrent()) return
  const id = nextWorkspaceId(
    { workspaces: project.workspaces.map(({ workspace_id }) => ({ id: workspace_id })) },
    occupied,
  )
  requestWorkspaceWizard({
    initialConfig: {
      directory: joinLocalPath(root, id),
      designTool: project.project_type,
      lockWorkspaceDirectory: true,
      managedWorkspaceRoot: root,
      parameters: {
        ...workspaceParameters(project, workspaceId),
        design: project.design_name,
        description: `Verify updated project sources against ${workspaceId}`,
      },
      project_context: {
        mode: 'select',
        project_id: project.project_id,
        project_name: project.name,
        project_root: root,
        project_json_path: joinLocalPath(root, 'project.json'),
      },
    },
  })
}

// Read-only summary of literal SDC declarations. Never evaluate Tcl or use
// secondary/generated clocks as rewrite targets.
export function clockDeclarations(content = '') {
  const lines = content.replace(/\\\r?\n/g, ' ').split(/\r?\n/)
  return lines.flatMap((line) => {
    if (/^\s*#/.test(line)) return []
    return line.split(';').flatMap((command) => {
      const match = /^\s*create_(generated_)?clock\s+(.+)$/i.exec(command)
      if (!match) return []
      const name = match[2].match(/(?:^|\s)-name\s+(?:\{([^}]+)\}|"([^"]+)"|(\S+))/i)
      const port = match[2].match(/\[get_(?:ports|pins)\s+([^\]]+)\]\s*$/i)
      return [
        {
          generated: Boolean(match[1]),
          name: name?.[1] ?? name?.[2] ?? name?.[3] ?? port?.[1] ?? match[2],
          definition: command.trim(),
        },
      ]
    })
  })
}
