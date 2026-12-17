import type { CopilotProfiles } from '../copilot/copilotProfiles'
import { redactSecrets } from '../copilot/copilotRedaction'
import {
  requestProviderCompletion,
  parseStructuredJsonWithRepair,
} from '../copilot/providerProbe'

export class AiProviderGateway {
  constructor(private readonly profiles: Pick<CopilotProfiles, 'turn'>) {}
  async structured<T>(prompt: string, validate: (v: unknown) => v is T): Promise<T> {
    const { config, key } = await this.profiles.turn()
    const model = config.roleBindings?.coding_repair || config.model
    if (config.sourceKind === 'offline' || config.mode !== 'byok' || !model.trim())
      throw Error('请选择可用的模型服务。')
    try {
      const text = await requestProviderCompletion(
        { ...config, provider: config.byokProvider, apiKey: key, model },
        redactSecrets(prompt, key),
      )
      const data = parseStructuredJsonWithRepair(text, validate)
      if (data === null || (key && JSON.stringify(data).includes(key)))
        throw Error('Invalid RTL response')
      return data
    } catch (error) {
      if (
        error instanceof Error &&
        error.message.startsWith('Copilot endpoint blocked by egress policy')
      )
        throw Error('RTL Studio blocked by egress policy: ' + config.egressPolicy)
      throw Error('模型请求失败或返回的 RTL 格式无效。')
    }
  }
}
