import { type ProjectManifest, type ProjectManifestMutation } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
import { invalidateProjectDiscovery } from '@/utils/projectManagementRead'

export async function mutateProjectManifest(
  projectRoot: string,
  mutation: ProjectManifestMutation,
): Promise<ProjectManifest> {
  const desktopApi = getDesktopApi()
  const result = await desktopApi.projectManifest.mutate({
    mutation: cloneForDesktopIpc(mutation),
    projectRoot,
  })
  invalidateProjectDiscovery()
  return result.manifest
}

function cloneForDesktopIpc<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T
}
