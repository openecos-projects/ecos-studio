import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import {
  desktopApiIpcChannels as channels,
  type CopilotCandidateAdopt,
  type CopilotConfigSaveInput,
  type CopilotSendMessageRequest,
} from '@ecos-studio/shared'
import type { CopilotCaller, CopilotService } from '../services/copilot/copilotService'

export type CopilotIpcService = Pick<
  CopilotService,
  | 'applyMacroProposal'
  | 'applyWorkspaceRtlPatch'
  | 'runWorkspaceFastcheck'
  | 'applyRtlProposal'
  | 'runFastcheck'
  | 'discoverLocalModels'
  | 'discoverLocalConfigs'
  | 'pickLocalConfigFile'
  | 'importLocalConfig'
  | 'fetchModels'
  | 'diagnoseAiProvider'
  | 'probeCapabilities'
  | 'setSessionApiKey'
  | 'clearSessionApiKey'
  | 'listThreads'
  | 'createThread'
  | 'selectThread'
  | 'deleteThread'
  | 'confirmProposal'
  | 'confirmProjectConfigProposal'
  | 'confirmTuningLaunchProposal'
  | 'dismissProposal'
  | 'focusLayoutTarget'
  | 'getPriorsStatus'
  | 'getStatus'
  | 'saveConfig'
  | 'clearApiKey'
  | 'sendMessage'
  | 'abort'
  | 'getHistory'
  | 'clearHistory'
>
type Handler = (event: IpcMainInvokeEvent, value?: unknown) => unknown

function invalid(): never {
  throw new Error('Invalid Copilot request.')
}

function record(value: unknown, fields: readonly string[]): Record<string, unknown> {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    ![null, Object.prototype].includes(Object.getPrototypeOf(value)) ||
    Object.keys(value).some((key) => !fields.includes(key))
  )
    return invalid()
  return value as Record<string, unknown>
}

function text(value: unknown, max: number, allowEmpty = false): string {
  if (typeof value !== 'string' || value.length > max || (!allowEmpty && !value.trim()))
    return invalid()
  return value
}

function option<const T extends string>(value: unknown, options: readonly T[]): T {
  return options.find((option) => option === value) ?? invalid()
}

function readConfig(value: unknown): CopilotConfigSaveInput {
  const data = record(value, [
    'sourceKind',
    'egressPolicy',
    'experienceMode',
    'credentialMode',
    'credentialFilePath',
    'credentialEnvVar',
    'customCaCertPath',
    'proxyUrl',
    'agentPriorsPath',
    'roleBindings',
    'allowPlaintextHttp',
    'mode',
    'localCliTool',
    'policy',
    'byokProvider',
    'baseUrl',
    'model',
    'apiKey',
  ])
  const config: CopilotConfigSaveInput = {}
  if (data.sourceKind !== undefined)
    config.sourceKind = option(data.sourceKind, [
      'local-discovered',
      'intranet-server',
      'local-cli',
      'cloud-byok',
      'offline',
    ])
  if (data.egressPolicy !== undefined)
    config.egressPolicy = option(data.egressPolicy, [
      'local_only',
      'intranet_only',
      'external_allowed',
    ])
  if (data.credentialMode !== undefined)
    config.credentialMode = option(data.credentialMode, [
      'none',
      'env',
      'file',
      'keyring',
      'session_memory',
    ])
  if (data.experienceMode !== undefined)
    config.experienceMode = option(data.experienceMode, ['beginner', 'expert'])
  if (data.allowPlaintextHttp !== undefined) {
    if (typeof data.allowPlaintextHttp !== 'boolean') return invalid()
    config.allowPlaintextHttp = data.allowPlaintextHttp
  }
  for (const name of [
    'credentialFilePath',
    'credentialEnvVar',
    'customCaCertPath',
    'proxyUrl',
    'agentPriorsPath',
  ] as const) {
    if (data[name] === undefined) continue
    const value = text(data[name], 4096, true)
    if (/\p{Cc}/u.test(value)) return invalid()
    config[name] = value
  }
  if (data.roleBindings !== undefined) {
    const roles = record(data.roleBindings, ['chat', 'coding_repair'])
    config.roleBindings = {}
    for (const name of ['chat', 'coding_repair'] as const)
      if (roles[name] !== undefined)
        config.roleBindings[name] = text(roles[name], 256, true)
  }
  if (data.mode !== undefined) config.mode = option(data.mode, ['local-cli', 'byok'])
  if (data.localCliTool !== undefined)
    config.localCliTool = option(data.localCliTool, ['claude', 'codex'])
  if (data.policy !== undefined)
    config.policy = option(data.policy, ['read-only', 'candidate', 'workspace-write'])
  if (data.byokProvider !== undefined)
    config.byokProvider = option(data.byokProvider, ['openai-compatible', 'anthropic'])
  if (data.baseUrl !== undefined) config.baseUrl = text(data.baseUrl, 2048)
  if (data.model !== undefined) {
    config.model = text(data.model, 256, true).trim()
    if (/\p{Cc}/u.test(config.model)) return invalid()
  }
  if (data.apiKey !== undefined) {
    config.apiKey = text(data.apiKey, 4096, true)
    if (/[^!-~]/.test(config.apiKey)) return invalid()
  }
  return config
}

function readAdoption(value: unknown): CopilotCandidateAdopt {
  const { workspaceId, candidateId, keys, expectedRevision, reason } = record(value, [
    'workspaceId',
    'candidateId',
    'keys',
    'expectedRevision',
    'reason',
  ])
  const result: CopilotCandidateAdopt = {
    workspaceId: text(workspaceId, 256),
    candidateId: text(candidateId, 256),
  }
  if (keys !== undefined) {
    if (!Array.isArray(keys) || keys.length > 128) return invalid()
    result.keys = keys.map((key) => text(key, 256))
  }
  if (expectedRevision !== undefined) {
    if (
      typeof expectedRevision !== 'number' ||
      !Number.isSafeInteger(expectedRevision) ||
      expectedRevision < 0
    )
      return invalid()
    result.expectedRevision = expectedRevision
  }
  if (reason !== undefined) result.reason = text(reason, 2048)
  return result
}

function readMessage(value: unknown): CopilotSendMessageRequest {
  const {
    prompt,
    role,
    history,
    activeStep,
    previewCandidateAdopt,
    confirmedCandidateAdopt,
  } = record(value, [
    'prompt',
    'role',
    'history',
    'activeStep',
    'previewCandidateAdopt',
    'confirmedCandidateAdopt',
  ])
  const request: CopilotSendMessageRequest = { prompt: text(prompt, 16_384) }
  if (role !== undefined) request.role = option(role, ['chat', 'coding_repair'])
  if (activeStep === null) request.activeStep = null
  else if (activeStep !== undefined) {
    request.activeStep = text(activeStep, 64)
    if (!/^[\w-]+$/.test(request.activeStep)) return invalid()
  }
  if (history !== undefined) {
    if (!Array.isArray(history) || history.length > 24) return invalid()
    request.history = history.map((item) => {
      const { role, content } = record(item, ['role', 'content'])
      return { role: option(role, ['user', 'assistant']), content: text(content, 16_384) }
    })
  }
  if (previewCandidateAdopt !== undefined) {
    if (confirmedCandidateAdopt !== undefined) return invalid()
    const { workspaceId, candidateId } = record(previewCandidateAdopt, [
      'workspaceId',
      'candidateId',
    ])
    request.previewCandidateAdopt = {
      workspaceId: text(workspaceId, 256),
      candidateId: text(candidateId, 256),
    }
  }
  if (confirmedCandidateAdopt !== undefined)
    request.confirmedCandidateAdopt = readAdoption(confirmedCandidateAdopt)
  return request
}

function caller(event: IpcMainInvokeEvent): CopilotCaller {
  const sender = event.sender
  const window = BrowserWindow.fromWebContents(sender)
  if (
    !window ||
    window.isDestroyed() ||
    sender.isDestroyed() ||
    event.senderFrame !== sender.mainFrame
  ) {
    throw new Error('Copilot requires an active desktop window.')
  }
  return { window, sender }
}

export function registerCopilotIpc(
  handle: (channel: string, handler: Handler) => void,
  service: CopilotIpcService,
): void {
  handle(channels.workspaceApplyRtlPatch, (event, value) => {
    const r = record(value, ['projectRoot', 'relativePath', 'content', 'baseSha256'])
    const baseSha256 = text(r.baseSha256, 64)
    if (!/^[a-f0-9]{64}$/i.test(baseSha256)) return invalid()
    return service.applyWorkspaceRtlPatch(caller(event), {
      projectRoot: text(r.projectRoot, 4096),
      relativePath: text(r.relativePath, 4096),
      content: text(r.content, 2 ** 21, true),
      baseSha256,
    })
  })
  handle(channels.workspaceRunFastcheck, (event, value) => {
    const r = record(value, ['projectRoot', 'files', 'top', 'overrides'])
    if (
      !Array.isArray(r.overrides) ||
      r.overrides.length > 128 ||
      (r.files !== undefined && (!Array.isArray(r.files) || r.files.length > 512))
    )
      return invalid()
    return service.runWorkspaceFastcheck(caller(event), {
      projectRoot: text(r.projectRoot, 4096),
      files: r.files?.map((f: unknown) => text(f, 4096)),
      top: r.top === undefined ? undefined : text(r.top, 256),
      overrides: r.overrides.map((v) => {
        const o = record(v, ['path', 'content'])
        return { path: text(o.path, 4096), content: text(o.content, 2 ** 21, true) }
      }),
    })
  })
  handle(channels.applyMacroProposal, (event, id) =>
    service.applyMacroProposal(caller(event), text(id, 64)),
  )
  handle(channels.applyRtlProposal, (event, id) =>
    service.applyRtlProposal(caller(event), text(id, 64)),
  )
  handle(channels.runFastcheck, (event, id) =>
    service.runFastcheck(caller(event), text(id, 64)),
  )
  handle(channels.copilotGetHistory, (event, value) =>
    service.getHistory(
      caller(event),
      value === undefined ? undefined : text(value, 4096),
    ),
  )
  handle(channels.copilotClearHistory, (event, value) =>
    service.clearHistory(
      caller(event),
      value === undefined ? undefined : text(value, 4096),
    ),
  )
  handle(channels.copilotSetSessionApiKey, (event, value) => {
    caller(event)
    const { key, endpoint } = record(value, ['key', 'endpoint'])
    const secret = text(key, 4096)
    if (/[^!-~]/.test(secret)) return invalid()
    return service.setSessionApiKey(
      secret,
      endpoint === undefined ? undefined : text(endpoint, 2048),
    )
  })
  handle(channels.copilotFocusLayoutTarget, (event, value) => {
    const { target, options } = record(value, ['target', 'options'])
    const fields = record(target, [
      'kind',
      'xUm',
      'yUm',
      'x1',
      'x2',
      'y1',
      'y2',
      'rule',
      'index',
      'name',
      'stepId',
    ])
    const opts = options === undefined ? {} : record(options, ['step', 'dbuPerMicron'])
    // The converter checks concrete kinds, numeric ranges and step names before native dispatch.
    return service.focusLayoutTarget(
      caller(event),
      fields as import('@ecos/ai-core').LayoutTarget,
      opts,
    )
  })
  handle(channels.copilotDiscoverLocalModels, (event) => {
    caller(event)
    return service.discoverLocalModels()
  })
  handle(channels.copilotDiscoverLocalConfigs, (event) => {
    caller(event)
    return service.discoverLocalConfigs()
  })
  handle(channels.copilotPickLocalConfigFile, (event) => {
    caller(event)
    return service.pickLocalConfigFile()
  })
  handle(channels.copilotImportLocalConfig, (event, value) => {
    caller(event)
    const data = record(value, ['sourcePath', 'allowExternal', 'model'])
    const sourcePath = text(data.sourcePath, 4096)
    if (/\p{Cc}/u.test(sourcePath)) return invalid()
    let allowExternal: boolean | undefined
    if (data.allowExternal !== undefined) {
      if (typeof data.allowExternal !== 'boolean') return invalid()
      allowExternal = data.allowExternal
    }
    let model: string | undefined
    if (data.model !== undefined) {
      model = text(data.model, 256, true).trim()
      if (/\p{Cc}/u.test(model)) return invalid()
    }
    return service.importLocalConfig({ sourcePath, allowExternal, model })
  })
  handle(channels.copilotFetchModels, (event, value) => {
    caller(event)
    return service.fetchModels(value === undefined ? undefined : readConfig(value))
  })
  handle(channels.copilotDiagnoseAiProvider, (event, value) => {
    caller(event)
    return service.diagnoseAiProvider(value === undefined ? undefined : readConfig(value))
  })
  handle(channels.copilotProbeCapabilities, (event, value) => {
    caller(event)
    return service.probeCapabilities(value === undefined ? undefined : readConfig(value))
  })
  handle(channels.copilotClearSessionApiKey, (event) => {
    caller(event)
    return service.clearSessionApiKey()
  })
  handle(channels.copilotListThreads, (event) => service.listThreads(caller(event)))
  handle(channels.copilotCreateThread, (event, value) =>
    service.createThread(
      caller(event),
      value === undefined ? undefined : text(value, 120, true),
    ),
  )
  handle(channels.copilotSelectThread, (event, value) =>
    service.selectThread(caller(event), text(value, 64)),
  )
  handle(channels.copilotDeleteThread, (event, value) =>
    service.deleteThread(caller(event), text(value, 64)),
  )
  handle(channels.copilotConfirmProposal, (event, value) =>
    service.confirmProposal(caller(event), text(value, 64)),
  )
  handle(channels.copilotConfirmProjectConfigProposal, (event, value) =>
    service.confirmProjectConfigProposal(caller(event), text(value, 64)),
  )
  handle(channels.copilotConfirmTuningLaunchProposal, (event, value) =>
    service.confirmTuningLaunchProposal(caller(event), text(value, 64)),
  )
  handle(channels.copilotDismissProposal, (event, value) =>
    service.dismissProposal(caller(event), text(value, 64)),
  )
  handle(channels.copilotGetPriorsStatus, (event) =>
    service.getPriorsStatus(caller(event)),
  )
  handle(channels.copilotGetStatus, (event) => service.getStatus(caller(event)))
  handle(channels.copilotSaveConfig, (event, value) => {
    caller(event)
    return service.saveConfig(readConfig(value))
  })
  handle(channels.copilotClearApiKey, (event) => {
    caller(event)
    return service.clearApiKey()
  })
  handle(channels.copilotSendMessage, (event, value) =>
    service.sendMessage(caller(event), readMessage(value)),
  )
  handle(channels.copilotAbort, (event, value) =>
    service.abort(caller(event), value === undefined ? undefined : text(value, 64)),
  )
}
