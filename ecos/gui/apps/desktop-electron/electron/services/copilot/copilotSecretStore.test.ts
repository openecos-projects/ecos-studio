import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CopilotSecretStore } from './copilotSecretStore'

vi.mock('electron', () => ({ safeStorage: undefined }))

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'copilot-secret-test-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function storage() {
  return {
    isEncryptionAvailable: vi.fn(() => true),
    getSelectedStorageBackend: vi.fn(() => 'kwallet6'),
    encryptString: vi.fn(() => Buffer.from([0x99, 0x82, 0x71])),
    decryptString: vi.fn(() => 'sk-secret-value'),
  }
}

describe('Copilot encrypted secret store', () => {
  it('round-trips OS ciphertext through an atomic private file and clears it', async () => {
    const safe = storage()
    const store = new CopilotSecretStore(directory, safe)
    expect(await store.getApiKey()).toBeNull()
    await store.setApiKey('sk-secret-value')
    const path = join(directory, 'copilot-secrets.json')
    const data = await readFile(path, 'utf8')
    expect(data).toBe(
      JSON.stringify({ encrypted: Buffer.from([0x99, 0x82, 0x71]).toString('base64') }),
    )
    expect(safe.encryptString).toHaveBeenCalledWith('sk-secret-value')
    expect(await readdir(directory)).toEqual(['copilot-secrets.json'])
    if (process.platform !== 'win32') expect((await stat(path)).mode & 0o777).toBe(0o600)
    expect(await store.hasApiKey()).toBe(true)
    expect(await store.getApiKey()).toBe('sk-secret-value')
    expect(safe.decryptString).toHaveBeenCalledWith(Buffer.from([0x99, 0x82, 0x71]))
    await store.clearApiKey()
    await store.clearApiKey()
    expect(await store.hasApiKey()).toBe(false)
  })

  it.each(['unavailable', 'basic_text'])(
    'fails closed with %s storage',
    async (backend) => {
      const safe = storage()
      const store = new CopilotSecretStore(directory, safe)
      await store.setApiKey('sk-secret-value')
      if (backend === 'unavailable') safe.isEncryptionAvailable.mockReturnValue(false)
      else safe.getSelectedStorageBackend.mockReturnValue(backend)
      expect(await store.hasApiKey()).toBe(true)
      await expect(store.setApiKey('new-key')).rejects.toThrow(
        'COPILOT_ENCRYPTION_UNAVAILABLE',
      )
      await expect(store.getApiKey()).resolves.toBeNull()
      expect(safe.decryptString).not.toHaveBeenCalled()
      expect(safe.encryptString).toHaveBeenCalledTimes(1)
    },
  )
})
