import { chmod, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CopilotSecretStore } from './copilotSecretStore'
import { CredentialResolver } from './credentialResolver'

vi.mock('electron', () => ({ safeStorage: undefined }))
let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'credential-'))
})
afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('headless credentials', () => {
  it.each(['basic_text', 'unavailable'])(
    'supports safe alternatives with %s keyring',
    async (backend) => {
      const storage = {
        isEncryptionAvailable: () => backend !== 'unavailable',
        getSelectedStorageBackend: () => backend,
        encryptString: vi.fn(),
        decryptString: vi.fn(),
      }
      const store = new CopilotSecretStore(directory, storage)
      expect(store.encryptionAvailable()).toBe(false)
      const lookup = vi.fn(() => store)
      const resolver = new CredentialResolver(lookup, {
        OPENAI_API_KEY: ' secret ',
        ECOS_AI_PRIVATE: 'local',
      })
      expect(await resolver.resolve({ kind: 'none' })).toBeNull()
      expect(await resolver.resolve({ kind: 'env', varName: 'OPENAI_API_KEY' })).toBe(
        'secret',
      )
      expect(await resolver.resolve({ kind: 'env', varName: 'ECOS_AI_PRIVATE' })).toBe(
        'local',
      )
      const ref = { kind: 'session_memory' as const, profileId: 'dev' }
      resolver.setSessionSecret('dev', 'http://localhost:8080', 'session')
      expect(await resolver.resolve(ref, 'http://localhost:8080')).toBe('session')
      await expect(resolver.resolve(ref, 'http://localhost:8000')).rejects.toThrow(
        'single-line',
      )
      await expect(resolver.resolve(ref, 'http://localhost:8080')).rejects.toThrow(
        'single-line',
      )
      resolver.setSessionSecret('dev', 'origin', 'session')
      resolver.dispose()
      await expect(resolver.resolve(ref, 'origin')).rejects.toThrow('single-line')
      expect(await readdir(directory)).toEqual([])
      const file = join(directory, 'secret')
      await writeFile(file, ' value\n', { mode: 0o600 })
      expect(await resolver.resolve({ kind: 'file', path: file })).toBe('value')
      expect(lookup).not.toHaveBeenCalled()
      await expect(
        resolver.resolve({ kind: 'keyring', keyId: 'default' }),
      ).rejects.toThrow('OS keyring unavailable')
      expect(storage.decryptString).not.toHaveBeenCalled()
      expect(storage.encryptString).not.toHaveBeenCalled()
    },
  )

  it('selects only the requested keyring slot', async () => {
    const getApiKey = vi.fn(async () => 'key')
    const resolver = new CredentialResolver((id) =>
      id === 'default' ? { getApiKey, encryptionAvailable: () => true } : undefined,
    )
    expect(await resolver.resolve({ kind: 'keyring', keyId: 'default' })).toBe('key')
    await expect(resolver.resolve({ kind: 'keyring', keyId: 'unknown' })).rejects.toThrow(
      'OS keyring unavailable',
    )
    expect(getApiKey).toHaveBeenCalledOnce()
  })

  it.each([
    'HOME',
    'PATH',
    'SSH_AUTH_SOCK',
    'GITHUB_TOKEN',
    'AWS_SECRET_ACCESS_KEY',
    'OPENAI_API_KEY\n',
    'lowercase_API_KEY',
    'ECOS_AI_' + 'X'.repeat(60),
  ])('rejects %s', async (varName) => {
    const resolver = new CredentialResolver(undefined, { [varName]: 'unrelated' })
    await expect(resolver.resolve({ kind: 'env', varName })).rejects.toThrow(
      'Unsupported',
    )
  })

  it('rejects unsafe file references and invalid content', async () => {
    const resolver = new CredentialResolver()
    const path = join(directory, 'key')
    const read = (file = path) => resolver.resolve({ kind: 'file', path: file })
    await expect(read()).rejects.toThrow('chmod 600')
    await expect(read(directory)).rejects.toThrow('chmod 600')
    await writeFile(path, 'secret')
    await chmod(path, 0o644)
    await expect(read()).rejects.toThrow('chmod 600')
    await chmod(path, 0o600)
    await symlink(path, path + '.link')
    await expect(read(path + '.link')).rejects.toThrow('chmod 600')
    if (process.getuid) {
      const uid = vi.spyOn(process, 'getuid').mockReturnValue(process.getuid() + 1)
      await expect(read()).rejects.toThrow('chmod 600')
      uid.mockRestore()
    }
    for (const content of ['\n', 'secret\nsecond', 'a'.repeat(4097), 'abc\0def']) {
      await writeFile(path, content)
      await expect(read()).rejects.toThrow('chmod 600')
    }
  })
})
