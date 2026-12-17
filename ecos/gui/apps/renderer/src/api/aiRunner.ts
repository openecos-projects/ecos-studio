import type { AiRunnerApi } from '@ecos-studio/shared'
import { getDesktopApi } from '@/platform/desktop'
function runner() {
  const api = getDesktopApi().aiRunner
  if (!api) throw Error('AI runner requires ECOS Studio desktop.')
  return api
}
export const aiRunnerApi: AiRunnerApi = {
  openLayout: (input) => runner().openLayout(input),
  getStatus: () => runner().getStatus(),
  startAutopilot: (input) => runner().startAutopilot(input),
  getAutopilot: (input) => runner().getAutopilot(input),
  submitDecision: (input) => runner().submitDecision(input),
  resumeWithCredentials: (input) => runner().resumeWithCredentials(input),
  startTuning: (input) => runner().startTuning(input),
  getTuning: (input) => runner().getTuning(input),
  approveTuningRound: (input) => runner().approveTuningRound(input),
  hardenTuningCandidate: (input) => runner().hardenTuningCandidate(input),
  cancelSession: (input) => runner().cancelSession(input),
  listSessions: (input) => runner().listSessions(input),
  reconcileSessions: (input) => runner().reconcileSessions(input),
  getActiveOperationSummaries: (input) => runner().getActiveOperationSummaries(input),
  subscribe: (input) => runner().subscribe(input),
  unsubscribe: (input) => runner().unsubscribe(input),
  onEvent: (listener) => runner().onEvent(listener),
}
