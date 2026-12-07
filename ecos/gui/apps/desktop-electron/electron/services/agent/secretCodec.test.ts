import { describe, expect, it, vi } from 'vitest'
import { electronLogger } from '../logger'
import { decodeSecret, encodeSecret, type SecretStorageLike } from './secretCodec'

vi.mock('../logger', () => ({ electronLogger: { warn: vi.fn() } }))

const storage = {
  isEncryptionAvailable: () => true,
  encryptString: vi.fn(() => Buffer.from([0, 42, 255])),
  decryptString: vi.fn(() => 'test-credential'),
} satisfies SecretStorageLike

describe('secret codec', () => {
  it('uses an explicitly versioned base64 envelope for encrypted bytes', () => {
    const encoded = encodeSecret('test-credential', storage)
    expect(encoded).toEqual({ __ecosSecretV1: 'safeStorage', ciphertext: 'ACr/' })
    expect(storage.encryptString).toHaveBeenCalledWith('test-credential')
    expect(decodeSecret(encoded, storage)).toEqual({
      value: 'test-credential',
      needsUpgrade: false,
    })
    expect(storage.decryptString).toHaveBeenCalledWith(Buffer.from([0, 42, 255]))
  })

  it('warns once for plaintext fallback and upgrades it when encryption becomes available', () => {
    const basicText = { ...storage, getSelectedStorageBackend: () => 'basic_text' }
    const fallback = encodeSecret('test-credential', basicText)
    expect(fallback).toEqual({
      __ecosSecretV1: 'plaintext-fallback',
      value: 'test-credential',
    })
    expect(encodeSecret('test-credential', null)).toEqual(fallback)
    expect(electronLogger.warn).toHaveBeenCalledTimes(1)
    expect(vi.mocked(electronLogger.warn).mock.calls.flat().join(' ')).not.toContain(
      'test-credential',
    )
    expect(decodeSecret(fallback, basicText)).toEqual({
      value: 'test-credential',
      needsUpgrade: false,
    })
    expect(decodeSecret(fallback, storage)).toEqual({
      value: 'test-credential',
      needsUpgrade: true,
    })
    expect(decodeSecret('legacy')).toEqual({ value: 'legacy', needsUpgrade: true })
  })

  it('returns null for missing storage, corrupt ciphertext, unfamiliar formats, and decrypt failures', () => {
    const envelope = { __ecosSecretV1: 'safeStorage', ciphertext: 'ACr/' }
    const broken = {
      ...storage,
      decryptString: () => {
        throw new Error('do not log this')
      },
    }
    expect(decodeSecret(envelope, broken)).toBeNull()
    expect(decodeSecret(envelope, null)).toBeNull()
    expect(decodeSecret({ ...envelope, ciphertext: 'invalid!' }, storage)).toBeNull()
    expect(
      decodeSecret({ __ecosSecretV1: 'other', value: 'test-credential' }, storage),
    ).toBeNull()
  })

  it('fails securely when encryption is available but fails to encrypt', () => {
    const broken = {
      ...storage,
      encryptString: () => {
        throw new Error('test-credential')
      },
    }
    expect(() => encodeSecret('test-credential', broken)).toThrow('Could not encrypt')
  })
})
