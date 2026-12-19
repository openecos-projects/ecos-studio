import type { CopilotStreamPayload } from '@ecos-studio/shared'
import {
  desktopText,
  errorEnvelope,
  externalEnvelope,
  readEnvelope,
} from '../errorEnvelope'
import { redactSecrets } from './copilotRedaction'

/** A provider may embed request bodies or credentials in any free-text field. */
export function providerEnvelope(error: unknown, message: string, key?: string | null) {
  const incoming = readEnvelope(error)
  if (!incoming) return
  const safe = externalEnvelope(incoming, message, 'provider')
  // A session credential need not have a recognizable key prefix.
  if (key && JSON.stringify(safe).includes(key)) return
  return safe
}

export function copilotFailure(
  error: unknown,
  key: string | null,
  provider: boolean,
): Extract<CopilotStreamPayload, { type: 'turn.error' }> {
  const raw = error instanceof Error ? error.message : ''
  const blocked = raw.startsWith('Copilot endpoint blocked by egress policy')
  const http = /^Copilot provider returned HTTP (\d{3})\.$/.exec(raw)
  let message = 'Copilot turn failed.'
  if (blocked) message = 'Copilot endpoint blocked by egress policy.'
  else if (http) message = 'Copilot provider returned HTTP ' + http[1] + '.'
  else if (provider)
    message = 'Copilot request failed. Check the provider configuration and connection.'
  else if (raw && !readEnvelope(error)) message = desktopText(redactSecrets(raw, key))

  let envelope = providerEnvelope(error, message, key)
  if (!envelope && blocked)
    envelope = errorEnvelope(
      'ai.provider.egress_blocked',
      'auth_security',
      'with_changes',
      message,
    )
  else if (!envelope && http?.[1].startsWith('5'))
    envelope = errorEnvelope(
      'ai.provider.upstream_unavailable',
      'external_dependency',
      'transient',
      message,
    )

  return { type: 'turn.error', message, ...(envelope ? { ecos_error: envelope } : {}) }
}
