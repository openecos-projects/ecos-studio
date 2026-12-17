import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { CopilotSecretStore } from './copilotSecretStore'

export type CredentialReference =
  | { kind: 'none' }
  | { kind: 'keyring'; keyId: string }
  | { kind: 'env'; varName: string }
  | { kind: 'file'; path: string }
  | { kind: 'session_memory'; profileId: string }

type SecretStore = Pick<CopilotSecretStore, 'encryptionAvailable' | 'getApiKey'>
const maxBytes = 4096

export function isCredentialVariable(name: string): boolean {
  return (
    /^[A-Z][A-Z0-9_]{1,63}$/.test(name) &&
    /^(?:ECOS_AI_[A-Z0-9_]+|(?:OPENAI|ANTHROPIC|DEEPSEEK|OPENROUTER|QWEN|DASHSCOPE|GEMINI|MISTRAL|OLLAMA|VLLM|SGLANG|LOCALAI|XINFERENCE|AZURE_OPENAI)_(?:API_KEY|TOKEN))$/.test(
      name,
    )
  )
}

function singleLine(value?: string | null): string {
  const secret = value?.trim()
  if (
    !secret ||
    /[\p{Cc}\p{Zl}\p{Zp}]/u.test(secret) ||
    Buffer.byteLength(secret) > maxBytes
  )
    throw new Error(
      'Provide a non-empty, single-line AI credential of at most 4096 bytes.',
    )
  return secret
}

async function readSecretFile(path: string): Promise<string> {
  const uid = process.getuid?.()
  const invalid = new Error(
    'Use an absolute path to a regular, owner-only credential file (chmod 600, at most 4096 bytes).',
  )
  if (uid === undefined || !isAbsolute(path)) throw invalid
  try {
    const before = await lstat(path)
    if (
      !before.isFile() ||
      before.uid !== uid ||
      before.mode & 0o077 ||
      before.size > maxBytes
    )
      throw invalid
    const handle = await open(
      path,
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    )
    try {
      const file = await handle.stat()
      if (
        !file.isFile() ||
        file.dev !== before.dev ||
        file.ino !== before.ino ||
        file.uid !== uid ||
        file.mode & 0o077 ||
        file.size > maxBytes
      )
        throw invalid
      const buffer = Buffer.alloc(maxBytes + 1)
      let size = 0
      while (size <= maxBytes) {
        const { bytesRead } = await handle.read(buffer, size, buffer.length - size, size)
        if (!bytesRead) break
        size += bytesRead
      }
      if (size !== file.size) throw invalid
      return singleLine(
        new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, size)),
      )
    } finally {
      await handle.close()
    }
  } catch {
    throw invalid
  }
}

export class CredentialResolver {
  private readonly memory = new Map<string, { endpoint: string; value: string }>()

  // v1 has one encrypted slot. A caller can supply a store per keyId for additional profiles.
  constructor(
    private readonly storeFor: (keyId: string) => SecretStore | undefined = () =>
      undefined,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  setSessionSecret(profileId: string, endpoint: string, value: string): void {
    if (!profileId || !endpoint) throw new Error('A profile and endpoint are required.')
    this.memory.set(profileId, { endpoint, value: singleLine(value) })
  }

  endpointChanged(profileId: string, endpoint: string): void {
    if (this.memory.get(profileId)?.endpoint !== endpoint) this.memory.delete(profileId)
  }

  dispose(): void {
    this.memory.clear()
  }

  // The trusted caller authorizes the destination (including any no-auth intranet profile).
  async resolve(ref: CredentialReference, endpoint?: string): Promise<string | null> {
    switch (ref.kind) {
      case 'none':
        return null
      case 'keyring': {
        const store = this.storeFor(ref.keyId)
        if (!store?.encryptionAvailable())
          throw new Error(
            'OS keyring unavailable. Unlock it or use an environment variable, private file or session credential.',
          )
        return singleLine(await store.getApiKey())
      }
      case 'env':
        if (!isCredentialVariable(ref.varName))
          throw new Error('Unsupported AI credential environment variable.')
        return singleLine(this.env[ref.varName])
      case 'file':
        return readSecretFile(ref.path)
      case 'session_memory':
        this.endpointChanged(ref.profileId, endpoint ?? '')
        return singleLine(this.memory.get(ref.profileId)?.value)
      default:
        throw new Error('Unsupported AI credential reference.')
    }
  }
}
