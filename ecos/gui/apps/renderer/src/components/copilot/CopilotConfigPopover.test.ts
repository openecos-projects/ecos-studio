// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { CopilotStatus } from '@ecos-studio/shared'
import CopilotConfigPopover from './CopilotConfigPopover.vue'

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: bridge }))
function setup() {
  const model = {
    providerLabel: 'vLLM',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'qwen',
    transport: 'openai-compatible',
    status: 'ready',
    networkScope: 'loopback',
    requiresApiKey: false,
  } as const
  const status = {
    config: {
      mode: 'byok',
      sourceKind: 'local-discovered',
      localCliTool: 'claude',
      egressPolicy: 'local_only',
      policy: 'read-only',
      baseUrl: model.baseUrl,
      model: '',
      byokProvider: 'openai-compatible',
      credentialMode: 'none',
      encryptionAvailable: false,
      hasApiKey: false,
    },
    localModels: [model],
    localClis: { claude: { availability: 'ready' } },
  } as CopilotStatus
  const copilot = {
    saveConfig: vi.fn(async (input) => input),
    getStatus: vi.fn(async () => status),
    discoverLocalModels: vi.fn(async () => [model]),
    discoverLocalConfigs: vi.fn(async () => []),
    pickLocalConfigFile: vi.fn(async () => ({ canceled: true })),
    importLocalConfig: vi.fn(async () => status.config),
    fetchModels: vi.fn(async () => ({ models: ['llama'] })),
    diagnoseAiProvider: vi.fn(async () => ({
      reachable: true,
      latencyMs: 12,
      proxyBypassed: true,
      detectedProxyUrl: 'http://localhost:8080',
      httpStatus: 200,
      discoveredModels: ['qwen'],
      fixHints: [],
    })),
    probeCapabilities: vi.fn(async () => ({
      ok: true,
      latencyMs: 100,
      capabilities: {
        streaming: true,
        toolCalling: false,
        structuredOutput: true,
        vision: false,
      },
      hints: ['请添加 --enable-auto-tool-choice'],
    })),
  }
  bridge.mockReturnValue({ copilot })
  const wrapper = mount(CopilotConfigPopover, {
    props: { status, initialView: 'advanced' },
    global: { plugins: [createPinia()] },
  })
  return {
    wrapper,
    copilot,
    source: wrapper.get('select[aria-label="模型来源"]'),
    button: (name: string) =>
      wrapper.findAll('button').find((b) => b.text().includes(name))!,
  }
}
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => useI18n().setLocale('en'))

describe('self-hosted model settings', () => {
  it('reuses a discovered model with one click and no key, displays capability hints', async () => {
    const { wrapper, copilot, button } = setup()
    await button('qwen').trigger('click')
    await flushPromises()
    expect(copilot.saveConfig).toHaveBeenCalledWith(
      expect.objectContaining({
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'qwen',
        egressPolicy: 'local_only',
        credentialMode: 'none',
      }),
    )
    expect(wrapper.find('input[type=password]').exists()).toBe(false)
    await button('自检').trigger('click')
    await flushPromises()
    expect(wrapper.text()).toContain('--enable-auto-tool-choice')
    expect(wrapper.text()).toContain('✓ JSON')
    expect(wrapper.text()).toContain('× 工具')
  })
  it('requires LAN plaintext consent and fetches the list without a key', async () => {
    const { source, wrapper, button, copilot } = setup()
    await source.setValue('intranet-server')
    await wrapper
      .get('[aria-label="服务地址"]')
      .setValue('http://model.example.internal:8000/v1')
    expect(button('拉取').attributes('disabled')).toBeDefined()
    await wrapper.get('[type=checkbox]').setValue(true)
    await button('拉取').trigger('click')
    await flushPromises()
    expect(copilot.fetchModels).toHaveBeenCalledWith(
      expect.objectContaining({
        credentialMode: 'none',
        allowPlaintextHttp: true,
        egressPolicy: 'intranet_only',
      }),
    )
    expect(wrapper.get('[aria-label="模型列表"]').text()).toContain('llama')
  })
  it.each(['env', 'file', 'session_memory'])(
    'supports %s without system encryption and keeps ECC policy independent',
    async (credentialMode) => {
      const { wrapper, source, copilot, button } = setup()
      await source.setValue('cloud-byok')
      expect(button('自检').attributes('disabled')).toBeDefined()
      await wrapper.get('[aria-label="数据安全"]').setValue('external_allowed')
      await wrapper.get('[aria-label="凭据方式"]').setValue(credentialMode)
      const field =
        credentialMode === 'env'
          ? '[placeholder=ECOS_AI_API_KEY]'
          : credentialMode === 'file'
            ? '[placeholder="/home/user/.config/ecos/key"]'
            : '[type=password]'
      await wrapper
        .get(field)
        .setValue(
          credentialMode === 'env'
            ? 'ECOS_AI_TEST'
            : credentialMode === 'file'
              ? '/home/key'
              : 'temporary',
        )
      await wrapper.trigger('submit')
      await flushPromises()
      expect(copilot.saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          policy: 'read-only',
          credentialMode,
          egressPolicy: 'external_allowed',
        }),
      )
      expect(wrapper.text()).toContain('系统加密不可用')
      if (credentialMode === 'session_memory')
        expect(wrapper.get<HTMLInputElement>(field).element.value).toBe('')
    },
  )
  it('warns about blocked cloud CLI and keeps offline local', async () => {
    const { source, wrapper } = setup()
    await source.setValue('local-cli')
    expect(wrapper.text()).toContain('已阻止')
    await source.setValue('offline')
    expect(wrapper.get('[aria-label="数据安全"]').attributes('disabled')).toBeDefined()
  })
})

it('checks connectivity before choosing a model and shows local routing', async () => {
  const { wrapper, button, copilot } = setup()
  await button('模型连通性一键自检').trigger('click')
  await flushPromises()
  expect(copilot.diagnoseAiProvider).toHaveBeenCalledOnce()
  expect(wrapper.text()).toContain('已绕过代理')
  expect(wrapper.text()).toContain('HTTP 200')
  expect(copilot.saveConfig).not.toHaveBeenCalled()
})

describe('simple mode local model and config import', () => {
  it('defaults to simple mode, shows no_models Ollama guidance, and imports local configs in one click', async () => {
    const localConfig = {
      id: 'cfg-1',
      label: 'DeepSeek Flash (免费托管)',
      sourceType: 'managed-env' as const,
      sourcePath: '/home/user/.config/ecos-studio/ai.env',
      provider: 'anthropic' as const,
      baseUrl: 'https://api.example.com',
      model: 'deepseek-flash',
      hasApiKey: true,
      networkScope: 'external' as const,
    }
    const status = {
      config: {
        mode: 'byok',
        sourceKind: 'local-discovered',
        localCliTool: 'claude',
        egressPolicy: 'local_only',
        policy: 'read-only',
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: '',
        byokProvider: 'openai-compatible',
        credentialMode: 'none',
        encryptionAvailable: false,
        hasApiKey: false,
      },
      localModels: [
        {
          providerLabel: 'Ollama',
          baseUrl: 'http://127.0.0.1:11434/v1',
          model: '',
          transport: 'openai-compatible',
          status: 'no_models',
          networkScope: 'loopback',
          requiresApiKey: false,
        },
      ],
      localConfigs: [localConfig],
      localClis: { claude: { availability: 'ready' } },
    } as CopilotStatus
    const importedConfig = {
      ...status.config,
      sourceKind: 'cloud-byok' as const,
      egressPolicy: 'external_allowed' as const,
      byokProvider: 'anthropic' as const,
      baseUrl: 'https://api.example.com',
      model: 'deepseek-flash',
      credentialMode: 'file' as const,
      hasApiKey: true,
    }
    const copilot = {
      saveConfig: vi.fn(async (input) => ({ ...status.config, ...input })),
      getStatus: vi.fn(async () => status),
      discoverLocalModels: vi.fn(async () => status.localModels),
      discoverLocalConfigs: vi.fn(async () => [localConfig]),
      pickLocalConfigFile: vi.fn(async () => ({ canceled: true })),
      importLocalConfig: vi.fn(async () => importedConfig),
      fetchModels: vi.fn(async () => ({ models: ['qwen-local'] })),
      diagnoseAiProvider: vi.fn(),
      probeCapabilities: vi.fn(async () => ({
        ok: true,
        latencyMs: 85,
        capabilities: { streaming: true },
        hints: [],
      })),
    }
    bridge.mockReturnValue({ copilot })
    const wrapper = mount(CopilotConfigPopover, {
      props: { status },
      global: { plugins: [createPinia()] },
    })
    expect(wrapper.text()).toContain('检测到本机 Ollama 服务已运行')
    expect(wrapper.text()).toContain('DeepSeek Flash (免费托管)')
    const importBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('一键导入'))!
    expect(importBtn.attributes('disabled')).toBeDefined()
    await wrapper.get('input[type="checkbox"]').setValue(true)
    await importBtn.trigger('click')
    await flushPromises()
    expect(copilot.importLocalConfig).toHaveBeenCalledWith({
      sourcePath: '/home/user/.config/ecos-studio/ai.env',
      allowExternal: true,
    })
    expect(copilot.probeCapabilities).toHaveBeenCalledOnce()
    expect(wrapper.text()).toContain('已导入并启用：deepseek-flash')
    expect(wrapper.text()).toContain('已接入并验证可用：deepseek-flash')

    // TEST-NET-1 is outside the private ranges used by the endpoint classifier.
    for (const [baseUrl, egressPolicy] of [
      ['http://192.0.2.10:8000', 'external_allowed'],
      ['http://model.example.internal:8000', 'intranet_only'],
    ] as const) {
      await wrapper.get('[aria-label="本机或内网模型地址"]').setValue(baseUrl)
      await wrapper
        .findAll('button')
        .find((b) => b.text().includes('探测模型'))!
        .trigger('click')
      await flushPromises()
      expect(copilot.fetchModels).toHaveBeenLastCalledWith(
        expect.objectContaining({
          baseUrl: baseUrl + '/v1',
          allowPlaintextHttp: egressPolicy === 'intranet_only',
          egressPolicy,
        }),
      )
    }
    expect(wrapper.text()).toContain('qwen-local')
  })
})

it('switches model setup controls in place and keeps the selected source', async () => {
  const { wrapper, source } = setup()
  const input = source.element as HTMLSelectElement
  const selected = input.value
  useI18n().setLocale('en')
  await flushPromises()
  expect(wrapper.attributes('aria-label')).toBe('Copilot settings')
  expect(source.attributes('aria-label')).toBe('Model source')
  expect(source.text()).not.toMatch(/\p{Script=Han}/u)
  useI18n().setLocale('zh-CN')
  await flushPromises()
  expect(wrapper.get('select[aria-label="模型来源"]').element).toBe(input)
  expect(input.value).toBe(selected)
  wrapper.unmount()
})
