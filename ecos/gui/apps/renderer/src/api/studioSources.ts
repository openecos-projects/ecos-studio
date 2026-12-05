import type { StudioSourcesApi } from '@ecos-studio/shared'
import { getOptionalStudioSourcesApi } from '@/platform/desktop'

function bridge(): StudioSourcesApi {
  const api = getOptionalStudioSourcesApi()
  if (!api) throw new Error('Project source editing requires ECOS Studio desktop.')
  return api
}

export const studioSourcesApi: StudioSourcesApi = {
  async listFiles(root) {
    return bridge().listFiles(root)
  },
  async readFile(root, path) {
    return bridge().readFile(root, path)
  },
  async writeFile(root, path, content) {
    return bridge().writeFile(root, path, content)
  },
  async searchFiles(root, query) {
    return bridge().searchFiles(root, query)
  },
  async readWorkspaceStepLog(request) {
    return bridge().readWorkspaceStepLog(request)
  },
  async diffWorkspace(root, workspace) {
    return bridge().diffWorkspace(root, workspace)
  },
}
