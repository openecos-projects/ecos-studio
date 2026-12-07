import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DESKTOP_MODEL_PROFILES_SETTING_KEY,
  type DesktopModelProfile,
} from '@ecos-studio/shared'
import { ModelProfileService, modelProfileApiKeySettingKey } from './modelProfileService'
import { BUILTIN_MODEL_PROFILES } from './profileConfigHome'
import * as profileConfigHome from './profileConfigHome'
import { SettingsStore } from '../settingsStore'
import type { SecretStorageLike } from './secretCodec'
import type { CodexDependencySettingsStore } from './codexDependencyService'

class MemorySettingsStore implements CodexDependencySettingsStore {
  private readonly values = new Map<string, unknown>()

  async get<T>(key: string): Promise<T | null> {
    if (!this.values.has(key)) return null
    return this.values.get(key) as T
  }

  async set(key: string, value: unknown): Promise<void> {
    this.values.set(key, value)
  }

  async delete(key: string): Promise<void> {
    this.values.delete(key)
  }
}

const BUILTIN_IDS = ['codex', 'glm', 'kimi', 'deepseek']
const NO_KEYS = {
  codex: false,
  glm: false,
  kimi: false,
  deepseek: false,
}

function customProfile(
  overrides: Partial<DesktopModelProfile> = {},
): DesktopModelProfile {
  return {
    id: 'myendpoint',
    name: 'My Endpoint',
    baseUrl: 'https://llm.example.com/v1',
    wireApi: 'responses',
    envKey: 'MY_API_KEY',
    models: [{ slug: 'my-model', displayName: 'My Model', contextWindow: 256_000 }],
    defaultModel: 'my-model',
    builtIn: false,
    ...overrides,
  }
}

const tempDirectories: string[] = []
const testStorage: SecretStorageLike = {
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(text).reverse(),
  decryptString: (encrypted) => Buffer.from(encrypted).reverse().toString(),
}

async function createTempDir() {
  const configRoot = await mkdtemp(join(tmpdir(), 'ecos-profiles-'))
  tempDirectories.push(configRoot)
  return configRoot
}

async function createService(
  settingsStore = new MemorySettingsStore(),
  secretStorage?: SecretStorageLike,
) {
  const configRoot = await createTempDir()
  const service = new ModelProfileService({ configRoot, settingsStore, secretStorage })
  return { configRoot, service, settingsStore }
}

describe('ModelProfileService', () => {
  afterEach(async () => {
    await Promise.all(
      tempDirectories
        .splice(0)
        .map((directory) => rm(directory, { force: true, recursive: true })),
    )
  })
  it('lists built-in profiles with codex active by default', async () => {
    const { service } = await createService()
    const state = await service.list()
    expect(state.activeProfileId).toBe('codex')
    expect(state.profiles.map((profile) => profile.id)).toEqual(BUILTIN_IDS)
    expect(state.apiKeyConfigured).toEqual(NO_KEYS)
  })

  it('migrates legacy settings keys once and deletes them', async () => {
    const settingsStore = new MemorySettingsStore()
    await settingsStore.set('agent.modelSource', 'glm')
    await settingsStore.set('agent.glmApiKey', ' glm-key ')
    await settingsStore.set('agent.openaiApiKey', 'sk-old')
    const { service } = await createService(settingsStore, testStorage)

    const state = await service.list()
    expect(state.activeProfileId).toBe('glm')
    expect(state.apiKeyConfigured).toEqual({ ...NO_KEYS, codex: true, glm: true })
    await expect(settingsStore.get('agent.modelSource')).resolves.toBeNull()
    await expect(settingsStore.get('agent.glmApiKey')).resolves.toBeNull()
    await expect(settingsStore.get('agent.openaiApiKey')).resolves.toBeNull()
    for (const [id, secret] of [
      ['glm', 'glm-key'],
      ['codex', 'sk-old'],
    ] as const) {
      await expect(settingsStore.get(modelProfileApiKeySettingKey(id))).resolves.toEqual({
        __ecosSecretV1: 'safeStorage',
        ciphertext: testStorage.encryptString(secret).toString('base64'),
      })
      await expect(service.getApiKey(id)).resolves.toBe(secret)
    }
  })

  it('upserts, selects, and deletes custom profiles', async () => {
    const { configRoot, service } = await createService()

    let state = await service.upsert(customProfile())
    expect(state.profiles.map((profile) => profile.id)).toEqual([
      ...BUILTIN_IDS,
      'myendpoint',
    ])

    state = await service.select('myendpoint')
    expect(state.activeProfileId).toBe('myendpoint')
    const configToml = await readFile(
      join(configRoot, 'myendpoint', 'config.toml'),
      'utf8',
    )
    expect(configToml).toContain('model = "my-model"')
    expect(configToml).toContain('wire_api = "responses"')
    expect(configToml).toContain('env_key = "MY_API_KEY"')

    state = await service.delete('myendpoint')
    expect(state.profiles.map((profile) => profile.id)).toEqual(BUILTIN_IDS)
    expect(state.activeProfileId).toBe('codex')
  })

  it('rejects invalid profiles at the backend boundary', async () => {
    const { service } = await createService()
    await expect(service.delete('unknown')).rejects.toThrow('Unknown model profile')
    await expect(service.upsert(customProfile({ id: '../escape' }))).rejects.toThrow(
      'Invalid model profile ID',
    )
    await expect(service.upsert(customProfile({ wireApi: 'chat' }))).rejects.toThrow(
      'Codex CLI',
    )
    await expect(service.upsert(customProfile({ name: 'bad\nname' }))).rejects.toThrow(
      'Invalid model profile name',
    )
    await expect(
      service.upsert(customProfile({ baseUrl: 'ftp://example.com' })),
    ).rejects.toThrow('Base URL')
    await expect(service.upsert(customProfile({ defaultModel: 'nope' }))).rejects.toThrow(
      'Choose a default model',
    )
  })

  it('persists built-in overrides, regenerates their config, and keeps their keys', async () => {
    const { configRoot, service, settingsStore } = await createService()
    await service.setApiKey('deepseek', 'saved-key')
    const original = BUILTIN_MODEL_PROFILES.find((profile) => profile.id === 'deepseek')!
    const edited = {
      ...original,
      name: 'My DeepSeek',
      baseUrl: 'https://gateway.example.com/v1',
      defaultModel: original.models[1]!.slug,
    }
    const saved = await service.upsert(edited)
    expect(saved.profiles.filter((profile) => profile.id === 'deepseek')).toEqual([
      { ...edited, hasApiKey: true },
    ])
    expect(saved.apiKeyConfigured.deepseek).toBe(true)
    const reopened = new ModelProfileService({ configRoot, settingsStore })
    expect(await reopened.activeProfile()).toEqual(edited)
    const toml = await readFile(join(configRoot, 'deepseek', 'config.toml'), 'utf8')
    expect(toml).toContain('base_url = "https://gateway.example.com/v1"')
    expect(toml).toContain(`model = "${edited.defaultModel}"`)
    expect(toml).not.toContain('saved-key')
    expect(original.name).toBe('DeepSeek')

    const reset = await reopened.delete('deepseek')
    expect(reset.activeProfileId).toBe('deepseek')
    expect(reset.profiles.find((profile) => profile.id === 'deepseek')).toEqual({
      ...original,
      hasApiKey: true,
    })
    expect(reset.apiKeyConfigured.deepseek).toBe(true)
    expect(await reopened.getApiKey('deepseek')).toBe('saved-key')
    await expect(reopened.delete('deepseek')).resolves.toMatchObject({
      activeProfileId: 'deepseek',
    })
  })

  it('derives built-in identity from the id, and supports the inherited Codex preset', async () => {
    const { service } = await createService()
    const saved = await service.upsert(customProfile({ builtIn: true }))
    expect(saved.profiles.find((profile) => profile.id === 'myendpoint')?.builtIn).toBe(
      false,
    )
    const codex = BUILTIN_MODEL_PROFILES[0]!
    const inherited = { ...codex, name: 'My Codex', builtIn: false }
    const state = await service.upsert(inherited)
    expect(state.profiles.find((profile) => profile.id === 'codex')).toEqual({
      ...inherited,
      builtIn: true,
      hasApiKey: false,
    })
    await expect(service.upsert(customProfile({ baseUrl: null }))).rejects.toThrow(
      'Base URL',
    )
    await expect(
      service.upsert({ ...codex, models: customProfile().models }),
    ).rejects.toThrow('Codex CLI')
  })

  it('does not reuse an in-flight write of the old configuration when saving an edit', async () => {
    const { configRoot, service, settingsStore } = await createService()
    await service.select('deepseek')
    const original = await service.activeProfile()
    const write = profileConfigHome.writeProfileConfigHome
    let release!: () => void
    let started!: () => void
    const blocked = new Promise<void>((resolve) => {
      release = resolve
    })
    const ready = new Promise<void>((resolve) => {
      started = resolve
    })
    const spy = vi
      .spyOn(profileConfigHome, 'writeProfileConfigHome')
      .mockImplementationOnce(async (...args) => {
        started()
        await blocked
        await write(...args)
      })
    try {
      const listing = service.list()
      await ready
      const updating = service.upsert({ ...original, name: 'Updated DeepSeek' })
      await vi.waitFor(async () => {
        expect(await settingsStore.get('agent.modelProfiles')).toMatchObject([
          { name: 'Updated DeepSeek' },
        ])
      })
      release()
      await Promise.all([listing, updating])
      expect(
        await readFile(join(configRoot, 'deepseek', 'config.toml'), 'utf8'),
      ).toContain('name = "Updated DeepSeek"')
    } finally {
      release()
      spy.mockRestore()
    }
  })

  it('stores only ciphertext and projects credential presence without returning credentials', async () => {
    const configRoot = await createTempDir()
    const filePath = join(configRoot, 'settings.json')
    const settingsStore = new SettingsStore({ filePath })
    const service = new ModelProfileService({
      configRoot,
      settingsStore,
      secretStorage: testStorage,
    })
    const key = 'sensitive-api-key'
    await service.upsert({ ...customProfile(), apiKey: key, hasApiKey: true })
    await expect(settingsStore.get(DESKTOP_MODEL_PROFILES_SETTING_KEY)).resolves.toEqual([
      customProfile(),
    ])
    await service.setApiKey('myendpoint', key)

    const raw = await readFile(filePath, 'utf8')
    expect(raw).toContain(testStorage.encryptString(key).toString('base64'))
    expect(raw).not.toContain(key)
    const state = await service.list()
    expect(state.encryptionAvailable).toBe(true)
    expect(state.profiles.find((profile) => profile.id === 'myendpoint')?.hasApiKey).toBe(
      true,
    )
    expect(state.apiKeyConfigured.myendpoint).toBe(true)
    expect(JSON.stringify(state)).not.toContain(key)
    expect(JSON.stringify(state)).not.toContain('ciphertext')
  })

  it('upgrades old profile strings on migration and falls back until a keyring becomes available', async () => {
    const settingsStore = new MemorySettingsStore()
    const codexKey = modelProfileApiKeySettingKey('codex')
    const kimiKey = modelProfileApiKeySettingKey('kimi')
    await settingsStore.set(codexKey, 'old-codex-key')
    let encryptionAvailable = true
    const { service } = await createService(settingsStore, {
      ...testStorage,
      isEncryptionAvailable: () => encryptionAvailable,
    })
    await expect(service.getApiKey('codex')).resolves.toBe('old-codex-key')
    await expect(settingsStore.get(codexKey)).resolves.toMatchObject({
      __ecosSecretV1: 'safeStorage',
    })

    encryptionAvailable = false
    const state = await service.setApiKey('kimi', 'fallback-key')
    expect(state.encryptionAvailable).toBe(false)
    await expect(settingsStore.get(kimiKey)).resolves.toEqual({
      __ecosSecretV1: 'plaintext-fallback',
      value: 'fallback-key',
    })
    expect(JSON.stringify(state)).not.toContain('fallback-key')

    encryptionAvailable = true
    await expect(service.getApiKey('kimi')).resolves.toBe('fallback-key')
    await expect(settingsStore.get(kimiKey)).resolves.toEqual({
      __ecosSecretV1: 'safeStorage',
      ciphertext: testStorage.encryptString('fallback-key').toString('base64'),
    })
  })

  it('treats failed decryption as an unconfigured key', async () => {
    const { service, settingsStore } = await createService(new MemorySettingsStore(), {
      ...testStorage,
      decryptString: () => {
        throw new Error('bad ciphertext')
      },
    })
    await settingsStore.set(modelProfileApiKeySettingKey('codex'), {
      __ecosSecretV1: 'safeStorage',
      ciphertext: 'AAAA',
    })
    await expect(service.getApiKey('codex')).resolves.toBeNull()
    expect(
      (await service.list()).profiles.find((profile) => profile.id === 'codex')
        ?.hasApiKey,
    ).toBe(false)
  })

  it('setApiKey stores the key and selects the profile', async () => {
    const { service } = await createService()
    await service.upsert(customProfile())
    const state = await service.setApiKey('myendpoint', ' my-key ')
    expect(state.activeProfileId).toBe('myendpoint')
    expect(state.apiKeyConfigured['myendpoint']).toBe(true)
    await expect(service.getApiKey('myendpoint')).resolves.toBe('my-key')
    await expect(service.select('missing')).rejects.toThrow('Unknown model profile')
  })
})
