import type { IpcMainInvokeEvent } from 'electron'
import {
  desktopApiIpcChannels as channels,
  desktopApiEventChannels,
  type AiRunnerApi,
} from '@ecos-studio/shared'
import type { AiRunnerService } from '../services/aiRunner/runnerService'

type Handler = (event: IpcMainInvokeEvent, input?: unknown) => unknown
type Api = Omit<AiRunnerApi, 'onEvent'>
export function registerAiRunnerIpc(
  handle: (channel: string, handler: Handler) => void,
  service?: AiRunnerService,
) {
  function register<K extends keyof Api>(channel: string, method: K) {
    handle(channel, ({ sender }, input) => {
      if (!service) throw Error('AI runner unavailable')
      const api = service.forWindow(sender.id, (event) => {
        if (!sender.isDestroyed())
          sender.send(desktopApiEventChannels.aiRunnerEvent, event)
      })
      // Every method validates the untrusted IPC input in the service before use.
      return (api[method] as (value: unknown) => unknown)(input)
    })
  }
  register(channels.aiRunnerOpenLayout, 'openLayout')
  register(channels.aiRunnerGetStatus, 'getStatus')
  register(channels.aiRunnerStartAutopilot, 'startAutopilot')
  register(channels.aiRunnerGetAutopilot, 'getAutopilot')
  register(channels.aiRunnerSubmitDecision, 'submitDecision')
  register(channels.aiRunnerResumeWithCredentials, 'resumeWithCredentials')
  register(channels.aiRunnerStartTuning, 'startTuning')
  register(channels.aiRunnerGetTuning, 'getTuning')
  register(channels.aiRunnerApproveTuningRound, 'approveTuningRound')
  register(channels.aiRunnerHardenTuningCandidate, 'hardenTuningCandidate')
  register(channels.aiRunnerCancelSession, 'cancelSession')
  register(channels.aiRunnerListSessions, 'listSessions')
  register(channels.aiRunnerReconcileSessions, 'reconcileSessions')
  register(channels.aiRunnerGetActiveOperationSummaries, 'getActiveOperationSummaries')
  register(channels.aiRunnerSubscribe, 'subscribe')
  register(channels.aiRunnerUnsubscribe, 'unsubscribe')
}
