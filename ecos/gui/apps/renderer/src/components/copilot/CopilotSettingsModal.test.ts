// @vitest-environment happy-dom
import { useI18n } from '@/i18n'
import { enableAutoUnmount, mount, flushPromises } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import type { CopilotStatus, CopilotConfigSaveInput } from '@ecos-studio/shared'
import { useCopilotStore } from '@/stores/copilotStore'
import CopilotSettingsModal from './CopilotSettingsModal.vue'

const { bridge } = vi.hoisted(() => ({ bridge: vi.fn() }))
vi.mock('@/platform/desktop', () => ({ getOptionalDesktopApi: bridge }))

const qwen = {
  baseUrl: 'http://127.0.0.1:9931/v1',
  model: 'Qwen4-35B-A3B',
  byokProvider: 'openai-compatible',
  credentialMode: 'none',
  allowPlaintextHttp: true,
  egressPolicy: 'intranet_only',
} as const

function localStatus() {
  const model = {
    providerLabel: 'vLLM',
    baseUrl: 'http://127.0.0.1:8000/v1',
    model: 'qwen',
    transport: 'openai-compatible',
    status: 'ready',
    networkScope: 'loopback',
    requiresApiKey: false,
  } as const
  return {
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
}

function setup(status = localStatus(), initialView?: 'simple' | 'advanced') {
  const pinia = createPinia()
  const store = useCopilotStore(pinia)
  store.status = status
  const copilot = {
    saveConfig: vi.fn(async ({ apiKey, ...input }: CopilotConfigSaveInput) => ({
      ...status.config,
      ...input,
      hasApiKey: !!apiKey,
    })),
    getStatus: vi.fn(async () => status),
    discoverLocalModels: vi.fn(async () => status.localModels),
    discoverLocalConfigs: vi.fn(async () => status.localConfigs ?? []),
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
  const wrapper = mount(CopilotSettingsModal, {
    attachTo: document.body,
    props: { initialView },
    global: { plugins: [pinia] },
  })
  const button = (name: string) => {
    const match = wrapper.findAll('button').find((b) => b.text().includes(name))
    if (!match) throw Error('Missing button ' + name)
    return match
  }
  const click = async (name: string) => {
    await button(name).trigger('click')
    await flushPromises()
  }
  return { store, wrapper, copilot, button, click }
}

async function openAdvanced() {
  const result = setup(localStatus(), 'advanced')
  result.store.openSettings()
  await flushPromises()
  return {
    ...result,
    source: result.wrapper.get<HTMLSelectElement>('select[aria-label="模型来源"]'),
  }
}

enableAutoUnmount(afterEach)
beforeEach(() => useI18n().setLocale('zh-CN'))
afterEach(() => {
  vi.restoreAllMocks()
  useI18n().setLocale('en')
})

describe('Copilot settings dialog', () => {
  it('stacks above an existing modal and returns focus to its trigger on Escape', async () => {
    const { wrapper, store } = setup()
    expect(wrapper.find('dialog').exists()).toBe(false)
    const show = vi.spyOn(HTMLDialogElement.prototype, 'showModal')
    const outer = document.createElement('dialog')
    const trigger = document.createElement('button')
    outer.append(trigger)
    document.body.append(outer)
    try {
      outer.showModal()
      trigger.focus()
      expect(document.activeElement).toBe(trigger)
      store.openSettings()
      await flushPromises()
      const dialog = wrapper.get<HTMLDialogElement>(
        'dialog.copilot-settings-dialog',
      ).element
      expect(show).toHaveBeenCalledTimes(2)
      expect(show.mock.contexts[0]).toBe(outer)
      expect(show.mock.contexts[1]).toBe(dialog)
      expect(outer.open).toBe(true)
      expect(dialog.open).toBe(true)
      expect(dialog.getAttribute('aria-label')).toBe('Copilot 设置')
      expect(wrapper.text()).toContain('AI 模型与 Copilot 设置')
      expect(wrapper.get('header .connection-pill').attributes('data-state')).toBe(
        'empty',
      )
      const modes = wrapper.get('[role="group"][aria-label="模型配置视图"]')
      expect(modes.findAll('button').map((b) => b.text())).toEqual([
        '简单模式',
        '高级配置',
      ])
      expect(
        wrapper.get('.copilot-settings-body form.config').attributes('aria-label'),
      ).toBe('Copilot 设置')
      const close = vi.spyOn(dialog, 'close')
      const closeButton = wrapper.get<HTMLButtonElement>(
        'button[aria-label="关闭"]',
      ).element
      closeButton.focus()
      expect(document.activeElement).toBe(closeButton)
      const escape = new Event('cancel', { cancelable: true })
      dialog.dispatchEvent(escape)
      await flushPromises()
      expect(escape.defaultPrevented).toBe(true)
      expect(close).toHaveBeenCalledOnce()
      expect(dialog.open).toBe(false)
      expect(store.showConfig).toBe(false)
      expect(wrapper.find('dialog').exists()).toBe(false)
      expect(outer.open).toBe(true)
      expect(document.activeElement).toBe(trigger)
    } finally {
      outer.close()
      outer.remove()
    }
  })

  it('ignores clicks inside, closes on backdrop click and can reopen and close from the header', async () => {
    const { wrapper, store, copilot } = setup()
    store.openSettings()
    await flushPromises()
    await wrapper.get('.copilot-settings-body').trigger('click')
    expect(store.showConfig).toBe(true)
    await wrapper.get('dialog').trigger('click')
    await flushPromises()
    expect(store.showConfig).toBe(false)
    store.openSettings()
    await flushPromises()
    expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(true)
    await wrapper.get('button[aria-label="关闭"]').trigger('click')
    await flushPromises()
    expect(store.showConfig).toBe(false)
    expect(copilot.saveConfig).not.toHaveBeenCalled()
  })

  it('loads missing status on open and honors the view requested by the store', async () => {
    const { wrapper, store, copilot } = setup()
    store.status = null
    const pending = Promise.withResolvers<CopilotStatus>()
    copilot.getStatus.mockReturnValueOnce(pending.promise)
    const refresh = vi.spyOn(store, 'refresh')
    store.openSettings('advanced')
    await flushPromises()
    expect(refresh).toHaveBeenCalledOnce()
    expect(wrapper.find('form.config').exists()).toBe(false)
    pending.resolve(localStatus())
    await flushPromises()
    expect(
      wrapper.get('form.config select[aria-label="模型来源"]').element,
    ).toHaveProperty('value', 'local-discovered')
    expect(store.open).toBe(false)
  })
})

describe('self-hosted model settings', () => {
  it('stages a discovered model, shows capability hints and saves only on apply', async () => {
    const { wrapper, store, copilot, click, button } = await openAdvanced()
    await click('qwen')
    expect(button('qwen').attributes('aria-pressed')).toBe('true')
    expect(wrapper.find('input[type=password]').exists()).toBe(false)
    await click('测试连接与能力自检')
    expect(copilot.probeCapabilities).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'qwen' }),
    )
    expect(wrapper.text()).toContain('--enable-auto-tool-choice')
    expect(wrapper.text()).toContain('✓ JSON')
    expect(wrapper.text()).toContain('× 工具')
    expect(copilot.saveConfig).not.toHaveBeenCalled()
    expect(button('保存并应用').attributes('type')).toBe('submit')
    await click('保存并应用')
    expect(copilot.saveConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        baseUrl: 'http://127.0.0.1:8000/v1',
        model: 'qwen',
        egressPolicy: 'local_only',
        credentialMode: 'none',
      }),
    )
    expect(store.showConfig).toBe(false)
  })
  it('requires LAN plaintext consent and fetches the list without a key', async () => {
    const { source, wrapper, button, copilot } = await openAdvanced()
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
      const { wrapper, source, copilot, button, store } = await openAdvanced()
      await source.setValue('cloud-byok')
      expect(button('测试连接与能力自检').attributes('disabled')).toBeDefined()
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
      expect(wrapper.text()).toContain('系统加密不可用')
      await wrapper.get('form.config').trigger('submit')
      await flushPromises()
      expect(copilot.saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({
          policy: 'read-only',
          credentialMode,
          egressPolicy: 'external_allowed',
        }),
      )
      expect(store.showConfig).toBe(false)
      if (credentialMode === 'session_memory') {
        expect(copilot.saveConfig).toHaveBeenCalledWith(
          expect.objectContaining({ apiKey: 'temporary' }),
        )
        store.openSettings('advanced')
        await flushPromises()
        expect(wrapper.get<HTMLInputElement>(field).element.value).toBe('')
      }
    },
  )
  it('warns about blocked cloud CLI and keeps offline local', async () => {
    const { source, wrapper } = await openAdvanced()
    await source.setValue('local-cli')
    expect(wrapper.text()).toContain('已阻止')
    await source.setValue('offline')
    expect(wrapper.get('[aria-label="数据安全"]').attributes('disabled')).toBeDefined()
  })
})

it('checks connectivity before choosing a model and shows local routing', async () => {
  const { wrapper, button, copilot } = await openAdvanced()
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
    const status = localStatus()
    status.config.baseUrl = 'http://127.0.0.1:11434/v1'
    status.localModels = [
      {
        ...status.localModels![0]!,
        providerLabel: 'Ollama',
        baseUrl: status.config.baseUrl,
        model: '',
        status: 'no_models',
      },
    ]
    status.localConfigs = [localConfig]
    const { wrapper, copilot, store } = setup(status)
    copilot.importLocalConfig.mockResolvedValue({
      ...status.config,
      sourceKind: 'cloud-byok',
      egressPolicy: 'external_allowed',
      byokProvider: 'anthropic',
      baseUrl: localConfig.baseUrl,
      model: localConfig.model,
      credentialMode: 'file',
      hasApiKey: true,
    })
    copilot.fetchModels.mockResolvedValue({ models: ['qwen-local'] })
    store.openSettings()
    await flushPromises()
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

describe('advanced settings draft', () => {
  it('keeps unsaved edits across both diagnostics, drawer changes and refreshed status', async () => {
    const { store, wrapper, source, click, copilot } = await openAdvanced()
    store.open = true
    await source.setValue('intranet-server')
    const draft = { baseUrl: 'https://models.internal/v1', model: 'draft-model' }
    await wrapper.get('[aria-label="服务地址"]').setValue(draft.baseUrl)
    await wrapper.get('input[placeholder="模型 ID"]').setValue(draft.model)
    const expectDraft = () => {
      expect(store.showConfig).toBe(true)
      expect(wrapper.get<HTMLDialogElement>('dialog').element.open).toBe(true)
      expect(wrapper.get('[aria-label="服务地址"]').element).toHaveProperty(
        'value',
        draft.baseUrl,
      )
      expect(wrapper.get('input[placeholder="模型 ID"]').element).toHaveProperty(
        'value',
        draft.model,
      )
      expect(copilot.saveConfig).not.toHaveBeenCalled()
    }
    await click('测试连接与能力自检')
    expect(copilot.probeCapabilities).toHaveBeenCalledWith(expect.objectContaining(draft))
    expectDraft()
    await click('模型连通性一键自检')
    expect(copilot.diagnoseAiProvider).toHaveBeenCalledWith(
      expect.objectContaining(draft),
    )
    expectDraft()
    store.draft = 'Review the current workspace'
    await flushPromises()
    expectDraft()
    store.open = false
    await flushPromises()
    expectDraft()
    const refreshed = localStatus()
    refreshed.config.model = 'another-model'
    copilot.getStatus.mockResolvedValueOnce(refreshed)
    await store.refresh()
    await flushPromises()
    expect(store.status?.config.model).toBe('another-model')
    expectDraft()
  })

  it('discards the discovered model on cancel without saving', async () => {
    const { store, click, button, copilot } = await openAdvanced()
    await click('qwen')
    expect(button('qwen').attributes('aria-pressed')).toBe('true')
    await click('取消')
    expect(store.showConfig).toBe(false)
    expect(copilot.saveConfig).not.toHaveBeenCalled()
    store.openSettings()
    await flushPromises()
    expect(button('qwen').attributes('aria-pressed')).toBe('false')
  })

  it('preserves the draft and reports a failed apply, then clears the key after a successful retry', async () => {
    const { store, wrapper, click, copilot } = await openAdvanced()
    await wrapper.get('.preset-qwen').trigger('click')
    await wrapper.get('[aria-label="凭据方式"]').setValue('session_memory')
    const apiKey = crypto.randomUUID()
    await wrapper.get('input[type=password]').setValue(apiKey)
    await wrapper.get('input[placeholder="模型 ID"]').setValue('retry-model')
    copilot.saveConfig.mockRejectedValueOnce(Error('Could not persist settings'))
    await click('保存并应用')
    expect(copilot.saveConfig).toHaveBeenCalledOnce()
    expect(store.showConfig).toBe(true)
    expect(wrapper.text()).toContain('Could not persist settings')
    expect(wrapper.get('[aria-label="服务地址"]').element).toHaveProperty(
      'value',
      qwen.baseUrl,
    )
    expect(wrapper.get('input[placeholder="模型 ID"]').element).toHaveProperty(
      'value',
      'retry-model',
    )
    expect(wrapper.get('input[type=password]').element).toHaveProperty('value', apiKey)
    await click('保存并应用')
    expect(copilot.saveConfig).toHaveBeenCalledTimes(2)
    expect(copilot.saveConfig).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'retry-model',
        baseUrl: qwen.baseUrl,
        credentialMode: 'session_memory',
        apiKey,
      }),
    )
    expect(store.showConfig).toBe(false)
    expect(wrapper.find('dialog').exists()).toBe(false)
    store.openSettings()
    await flushPromises()
    expect(wrapper.get('input[type=password]').element).toHaveProperty('value', '')
  })

  it('switches language in place without losing source, model or ECC permissions', async () => {
    const { wrapper, source, click } = await openAdvanced()
    await wrapper.get('.preset-qwen').trigger('click')
    const policy = wrapper.get<HTMLSelectElement>('[aria-label="ECC 权限"]')
    expect(policy.findAll('option').map((option) => option.attributes('value'))).toEqual([
      'read-only',
      'candidate',
      'workspace-write',
    ])
    await policy.setValue('candidate')
    await click('模型连通性一键自检')
    expect(wrapper.text()).toContain('已绕过代理')
    useI18n().setLocale('en')
    await flushPromises()
    expect(wrapper.get('dialog').attributes('aria-label')).toBe('Copilot settings')
    expect(wrapper.get('form.config').attributes('aria-label')).toBe('Copilot settings')
    expect(source.attributes('aria-label')).toBe('Model source')
    expect(wrapper.get('dialog').element.outerHTML).not.toMatch(/\p{Script=Han}/u)
    expect(policy.element.value).toBe('candidate')
    useI18n().setLocale('zh-CN')
    await flushPromises()
    expect(wrapper.get('select[aria-label="模型来源"]').element).toBe(source.element)
    expect(source.element.value).toBe('intranet-server')
    expect(wrapper.get('[aria-label="ECC 权限"]').element).toHaveProperty(
      'value',
      'candidate',
    )
    expect(wrapper.get('input[placeholder="模型 ID"]').element).toHaveProperty(
      'value',
      qwen.model,
    )
    expect(wrapper.text()).toContain('已绕过代理')
  })
})

it.each(['simple', 'advanced'] as const)(
  'prefills and saves the local Qwen preset in %s mode',
  async (view) => {
    const { store, wrapper, click, copilot } = setup()
    store.openSettings(view)
    await flushPromises()
    const preset = wrapper.get('button.preset-qwen')
    expect(preset.text()).toContain('本机 / 内网 Qwen（OpenAI 兼容）')
    await preset.trigger('click')
    expect(copilot.saveConfig).not.toHaveBeenCalled()
    if (view === 'simple') {
      expect(wrapper.get('[aria-label="快捷协议"]').element).toHaveProperty(
        'value',
        qwen.byokProvider,
      )
      expect(wrapper.get('[aria-label="快捷服务地址"]').element).toHaveProperty(
        'value',
        qwen.baseUrl,
      )
      expect(wrapper.get('[aria-label="快捷模型 ID"]').element).toHaveProperty(
        'value',
        qwen.model,
      )
      await click('保存并启用')
      expect(store.showConfig).toBe(true)
      await click('完成')
    } else {
      expect(wrapper.get('[aria-label="模型来源"]').element).toHaveProperty(
        'value',
        'intranet-server',
      )
      expect(wrapper.get('[aria-label="服务地址"]').element).toHaveProperty(
        'value',
        qwen.baseUrl,
      )
      expect(wrapper.get('input[placeholder="模型 ID"]').element).toHaveProperty(
        'value',
        qwen.model,
      )
      expect(wrapper.get('[aria-label="凭据方式"]').element).toHaveProperty(
        'value',
        'none',
      )
      expect(wrapper.get('input[type=checkbox]').element).toHaveProperty('checked', true)
      expect(wrapper.get('[aria-label="数据安全"]').element).toHaveProperty(
        'value',
        qwen.egressPolicy,
      )
      await click('保存并应用')
      expect(copilot.saveConfig).toHaveBeenCalledWith(
        expect.objectContaining({ sourceKind: 'intranet-server' }),
      )
    }
    expect(store.showConfig).toBe(false)
    expect(copilot.saveConfig).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining(qwen),
    )
  },
)

it('offers a blank write-only quick API key field and clears the new key after saving', async () => {
  const status = localStatus()
  status.config.hasApiKey = true
  status.config.model = 'model'
  const { wrapper, store, copilot, click } = setup(status)
  store.openSettings()
  await flushPromises()
  const field = wrapper.get<HTMLInputElement>(
    'input[type="password"][aria-label="快捷 API Key"]',
  )
  expect(field.element.value).toBe('')
  const apiKey = crypto.randomUUID()
  await field.setValue(apiKey)
  await click('保存并启用')
  expect(copilot.saveConfig).toHaveBeenCalledWith(expect.objectContaining({ apiKey }))
  expect(field.element.value).toBe('')
})
