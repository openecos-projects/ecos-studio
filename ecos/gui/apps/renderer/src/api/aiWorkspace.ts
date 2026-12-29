import type { AiWorkspaceApi } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'

function workspace() {
  const api = getDesktopApi().aiWorkspace
  if (!api) throw Error('AI workspace requires ECOS Studio desktop.')
  return api
}
export const aiWorkspaceApi: AiWorkspaceApi = {
  pickLocalRtl: (input) => workspace().pickLocalRtl(input),
  inspectLocalRtl: (input) => workspace().inspectLocalRtl(input),
  createProjectFromIntake: (input) => workspace().createProjectFromIntake(input),
  createDemoProject: (input) => workspace().createDemoProject(input),
  loadProjectRtlContext: (input) => workspace().loadProjectRtlContext(input),
  previewDraft: (input) => workspace().previewDraft(input),
  generateDraft: (input) => workspace().generateDraft(input),
  simulateDraft: (input) => workspace().simulateDraft(input),
  applyDraft: (input) => workspace().applyDraft(input),
  launchAutoClosure: (input) => workspace().launchAutoClosure(input),
  autoClosureStatus: (input) => workspace().autoClosureStatus(input),
  selectBaseline: (input) => workspace().selectBaseline(input),
  openCandidate: (input) => workspace().openCandidate(input),
}
