import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildImportConfigSaveInput,
  discoverLocalConfigs,
  parseLocalModelConfigFile,
  writeManagedCredentialFile,
} from './localConfigImport'

const tempDirs: string[] = []
async function makeDir() {
  const dir = await mkdtemp(join(tmpdir(), 'ecos-local-ai-config-'))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

describe('localConfigImport', () => {
  it('parses AI_MANAGED .env files without leaking API key in candidate metadata', async () => {
    const dir = await makeDir()
    const envFile = join(dir, 'managed-ai.env')
    await writeFile(
      envFile,
      [
        'AI_MANAGED_PROVIDER_KIND=anthropic',
        'AI_MANAGED_BASE_URL=https://api.example.com',
        'AI_MANAGED_MODEL=deepseek-flash',
        'AI_MANAGED_MODEL_LABEL=DeepSeek Flash (免费托管)',
        'AI_MANAGED_API_KEY=sk-secret-test-key-12345',
      ].join('\n'),
      'utf8',
    )
    const parsed = await parseLocalModelConfigFile(envFile, 'managed-env')
    expect(parsed).not.toBeNull()
    expect(parsed!.candidate).toMatchObject({
      label: 'DeepSeek Flash (免费托管)',
      provider: 'anthropic',
      baseUrl: 'https://api.example.com',
      model: 'deepseek-flash',
      hasApiKey: true,
      networkScope: 'external',
    })
    expect(JSON.stringify(parsed!.candidate)).not.toContain('sk-secret-test-key')
    expect(parsed!.apiKey).toBe('sk-secret-test-key-12345')
  })

  it('parses Claude settings.json and Codex config.toml with sibling auth.json', async () => {
    const dir = await makeDir()
    const claudeDir = join(dir, '.claude')
    const codexDir = join(dir, '.codex')
    await writeFile(
      join(dir, 'claude-settings.json'),
      JSON.stringify({
        env: {
          ANTHROPIC_BASE_URL: 'http://192.0.2.10:8080',
          ANTHROPIC_AUTH_TOKEN: 'tok-claude-lan',
          ANTHROPIC_MODEL: 'claude-lan-model',
        },
      }),
      'utf8',
    )
    const parsedClaude = await parseLocalModelConfigFile(
      join(dir, 'claude-settings.json'),
      'claude-settings',
    )
    expect(parsedClaude?.candidate).toMatchObject({
      provider: 'anthropic',
      baseUrl: 'http://192.0.2.10:8080',
      model: 'claude-lan-model',
      networkScope: 'external',
      hasApiKey: true,
    })

    await mkdir(claudeDir, { recursive: true })
    await mkdir(codexDir, { recursive: true })
    await writeFile(
      join(codexDir, 'config.toml'),
      [
        'model = "gpt-lan"',
        'model_provider = "lan"',
        '[model_providers.lan]',
        'base_url = "http://127.0.0.1:8000/v1"',
      ].join('\n'),
      'utf8',
    )
    await writeFile(
      join(codexDir, 'auth.json'),
      JSON.stringify({ OPENAI_API_KEY: 'sk-codex-local' }),
      'utf8',
    )
    const found = await discoverLocalConfigs({ home: dir })
    expect(found).toContainEqual(
      expect.objectContaining({
        sourceType: 'codex-config',
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'gpt-lan',
        networkScope: 'loopback',
        hasApiKey: true,
      }),
    )
  })

  it('enforces external consent and writes 0600 credential file when keyring is unavailable', async () => {
    const dir = await makeDir()
    const envFile = join(dir, 'ai.env')
    await writeFile(
      envFile,
      [
        'AI_MANAGED_PROVIDER_KIND=anthropic',
        'AI_MANAGED_BASE_URL=https://api.example.com',
        'AI_MANAGED_MODEL=deepseek-flash',
        'AI_MANAGED_API_KEY=sk-my-secret-value',
      ].join('\n'),
      'utf8',
    )
    const parsed = (await parseLocalModelConfigFile(envFile, 'managed-env'))!
    expect(() =>
      buildImportConfigSaveInput(
        parsed,
        { sourcePath: envFile, allowExternal: false },
        { encryptionAvailable: false },
      ),
    ).toThrow('允许公网连接')

    const keyFile = await writeManagedCredentialFile(
      parsed.apiKey!,
      'anthropic|https://api.example.com',
      join(dir, 'creds'),
    )
    const info = await stat(keyFile)
    expect(info.mode & 0o777).toBe(0o600)
    expect((await readFile(keyFile, 'utf8')).trim()).toBe('sk-my-secret-value')

    const saveInput = buildImportConfigSaveInput(
      parsed,
      { sourcePath: envFile, allowExternal: true },
      { encryptionAvailable: false, credentialFilePath: keyFile },
    )
    expect(saveInput).toMatchObject({
      sourceKind: 'cloud-byok',
      egressPolicy: 'external_allowed',
      byokProvider: 'anthropic',
      baseUrl: 'https://api.example.com',
      model: 'deepseek-flash',
      credentialMode: 'file',
      credentialFilePath: keyFile,
    })
  })
})

it('discovers the documented user config and accepts other paths only when supplied', async () => {
  const home = await makeDir()
  const config = join(home, '.config', 'ecos-studio')
  await mkdir(config, { recursive: true })
  const text = (model: string) =>
    'AI_MANAGED_PROVIDER_KIND=anthropic\nAI_MANAGED_BASE_URL=https://example.com\nAI_MANAGED_MODEL=' +
    model
  await writeFile(join(config, 'ai.env'), text('user'))
  const extra = join(home, 'custom.env')
  await writeFile(extra, text('custom'))
  expect(
    (await discoverLocalConfigs({ home })).map((candidate) => candidate.model),
  ).toEqual(['user'])
  expect(
    (await discoverLocalConfigs({ home, extraPaths: [extra] })).map(
      (candidate) => candidate.model,
    ),
  ).toEqual(['user', 'custom'])
})

it.each(['AI_MANAGED', 'ECOS_AI', 'OPENAI', 'ANTHROPIC', 'DEEPSEEK'])(
  'uses %s_API_KEY_FILE without exposing the reference or secret',
  async (prefix) => {
    const home = await makeDir()
    const sourcePath = join(home, 'local.env')
    const file = join(home, 'credential')
    const value = crypto.randomUUID()
    await writeFile(file, value, { mode: 0o600 })
    const config =
      prefix +
      '_BASE_URL=http://localhost:8000/v1\n' +
      prefix +
      '_API_KEY_FILE=~/credential'
    await writeFile(sourcePath, config)
    const parsed = (await parseLocalModelConfigFile(sourcePath, 'managed-env', {
      HOME: home,
    }))!
    expect(parsed.apiKeyFile).toBe(file)
    expect(parsed.apiKey).toBeUndefined()
    expect(parsed.candidate.hasApiKey).toBe(true)
    expect(JSON.stringify(parsed.candidate)).not.toContain(file)
    expect(JSON.stringify(parsed)).not.toContain(value)
    for (const encryptionAvailable of [true, false]) {
      expect(
        buildImportConfigSaveInput(parsed, { sourcePath }, { encryptionAvailable }),
      ).toMatchObject({
        credentialMode: 'file',
        credentialFilePath: file,
      })
    }
    await writeFile(sourcePath, config + '\n' + prefix + '_API_KEY=' + value)
    const override = await parseLocalModelConfigFile(sourcePath)
    expect(override?.apiKey).toBe(value)
    expect(override?.apiKeyFile).toBeUndefined()
  },
)

it.each(['api_key_file', 'apiKeyFile'])(
  'rejects unusable %s paths and accepts regular files',
  async (field) => {
    const home = await makeDir()
    const sourcePath = join(home, 'local.json')
    const file = join(home, 'credential')
    async function parse(path: string) {
      await writeFile(
        sourcePath,
        JSON.stringify({ baseUrl: 'http://localhost:8000/v1', [field]: path }),
      )
      return parseLocalModelConfigFile(sourcePath)
    }
    for (const path of ['relative', file, home]) expect(await parse(path)).toBeNull()
    await writeFile(file, crypto.randomUUID(), { mode: 0o600 })
    expect((await parse(file))?.apiKeyFile).toBe(file)
  },
)

it('scans the first 16 sorted provider files, deduplicates ai.env and expands the selected home', async () => {
  const home = await makeDir()
  const root = join(home, '.config', 'ecos-studio')
  const providers = join(root, 'providers')
  await mkdir(join(providers, '00.env'), { recursive: true })
  await writeFile(join(home, 'credential'), crypto.randomUUID(), { mode: 0o600 })
  const baseUrl = 'http://localhost:8000/v1'
  const env =
    'ECOS_AI_BASE_URL=' + baseUrl + '\nECOS_AI_API_KEY_FILE=~/credential\nECOS_AI_MODEL='
  await writeFile(join(root, 'ai.env'), env + 'first')
  await writeFile(join(providers, 'a.txt'), env + 'skip')
  await writeFile(join(providers, 'a.env'), env + 'first')
  await writeFile(join(providers, 'b.json'), JSON.stringify({ baseUrl, model: 'second' }))
  const ids = Array.from({ length: 16 }, (_, i) => String(20 - i))
  for (const id of ids)
    await writeFile(join(providers, 'z' + id.padStart(2, '0') + '.env'), env + id)
  const found = await discoverLocalConfigs({ home, env: {} })
  expect(found.map((item) => item.model)).toEqual([
    'first',
    'second',
    ...ids.reverse().slice(0, 14),
  ])
  expect(found.every((item) => item.sourceType === 'managed-env')).toBe(true)
  expect(found[0].sourcePath).toBe(join(root, 'ai.env'))
  expect(found[2].hasApiKey).toBe(true)
})
