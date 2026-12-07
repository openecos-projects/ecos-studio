import { electronLogger } from '../logger'

export interface SecretStorageLike {
  isEncryptionAvailable(): boolean
  encryptString(plainText: string): Buffer
  decryptString(encrypted: Buffer): string
  getSelectedStorageBackend?(): string
}

type StoredSecret =
  | { __ecosSecretV1: 'safeStorage'; ciphertext: string }
  | { __ecosSecretV1: 'plaintext-fallback'; value: string }

interface DecodedSecret {
  value: string
  needsUpgrade: boolean
}

let warnedAboutFallback = false

export function isSecretEncryptionAvailable(storage?: SecretStorageLike | null): boolean {
  // Electron's Linux basic_text backend uses a publicly known encryption key.
  return (
    storage?.isEncryptionAvailable() === true &&
    storage.getSelectedStorageBackend?.() !== 'basic_text'
  )
}

export function encodeSecret(
  plaintext: string,
  storage?: SecretStorageLike | null,
): StoredSecret {
  if (storage && isSecretEncryptionAvailable(storage)) {
    try {
      return {
        __ecosSecretV1: 'safeStorage',
        ciphertext: storage.encryptString(plaintext).toString('base64'),
      }
    } catch {
      throw new Error('Could not encrypt the API key with OS secret storage.')
    }
  }
  if (!warnedAboutFallback) {
    warnedAboutFallback = true
    electronLogger.warn(
      '[agent] OS secret storage is unavailable. API keys will be stored in plaintext in the private settings file.',
    )
  }
  return { __ecosSecretV1: 'plaintext-fallback', value: plaintext }
}

export function decodeSecret(
  stored: unknown,
  storage?: SecretStorageLike | null,
): DecodedSecret | null {
  if (typeof stored === 'string') return { value: stored, needsUpgrade: true }
  if (!stored || typeof stored !== 'object' || Array.isArray(stored)) return null

  const record = stored as Record<string, unknown>
  if (
    record.__ecosSecretV1 === 'plaintext-fallback' &&
    typeof record.value === 'string'
  ) {
    return { value: record.value, needsUpgrade: isSecretEncryptionAvailable(storage) }
  }
  if (record.__ecosSecretV1 === 'safeStorage' && typeof record.ciphertext === 'string') {
    try {
      if (!storage?.isEncryptionAvailable()) return null
      const encrypted = Buffer.from(record.ciphertext, 'base64')
      if (!encrypted.length || encrypted.toString('base64') !== record.ciphertext) {
        return null
      }
      return { value: storage.decryptString(encrypted), needsUpgrade: false }
    } catch {
      return null
    }
  }
  return null
}
