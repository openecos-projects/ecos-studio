import type { StudioSourcesApi } from '@ecos-studio/shared'
import { getStudioSourcesApi } from '@/platform/desktop'

export const studioSourcesApi: StudioSourcesApi = {
  async scaffoldTemplate(targetDir, templateId) {
    return getStudioSourcesApi().scaffoldTemplate(targetDir, templateId)
  },
  async listFiles(root) {
    return getStudioSourcesApi().listFiles(root)
  },
  async readFile(root, path) {
    return getStudioSourcesApi().readFile(root, path)
  },
  async writeFile(...args) {
    return getStudioSourcesApi().writeFile(...args)
  },
  async searchFiles(root, query) {
    return getStudioSourcesApi().searchFiles(root, query)
  },
  async readWorkspaceStepLog(request) {
    return getStudioSourcesApi().readWorkspaceStepLog(request)
  },
  async diffWorkspace(root, workspace) {
    return getStudioSourcesApi().diffWorkspace(root, workspace)
  },
}
